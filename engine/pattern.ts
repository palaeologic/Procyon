import type { Condition, LinkCondition, ValueCondition } from "../contract/explorer.ts";
import { Stopped, type Budget } from "./run.ts";
import { CLASS, ENTITY, RELATIONSHIP, type Scope } from "./scope.ts";
import { fold } from "./text.ts";

/** Whether a record passes one condition, and how many neighbours it counted. */
type Test = (item: number) => { pass: boolean; count: number };

/** Records of a class that meet every condition, in label order, with the count behind each link condition. */
export function matchPattern(scope: Scope, type: string, where: Condition[], budget: Budget) {
  const { at } = scope;
  const accepted = scope.within(type);
  if (!accepted.length) throw new Stopped("not-found");
  const tests = where.map(condition => compile(scope, condition, budget));
  const links = where.map(isLink);
  const matches: { item: number; counts: number[] }[] = [];
  for (const item of at.byRank) {
    budget.spend();
    if (at.category[item] !== ENTITY || !scope.isIn(accepted, item)) continue;
    const counts: number[] = [];
    const pass = tests.every((test, i) => {
      const result = test(item);
      if (links[i]) counts.push(result.count);
      return result.pass;
    });
    if (pass) matches.push({ item, counts });
  }
  return matches;
}

/** Whether a record meets all of these conditions. */
export function meets(scope: Scope, where: Condition[], budget: Budget): (item: number) => boolean {
  const tests = where.map(condition => compile(scope, condition, budget));
  return item => tests.every(test => test(item).pass);
}

const isLink = (condition: Condition): condition is LinkCondition => "direction" in condition;

function known(scope: Scope, id: string, category: number): number {
  const item = scope.find(id);
  if (item === undefined || scope.at.category[item] !== category) throw new Stopped("not-found");
  return item;
}

function compile(scope: Scope, condition: Condition, budget: Budget): Test {
  return isLink(condition) ? linkTest(scope, condition, budget) : valueTest(scope, condition, budget);
}

function linkTest(scope: Scope, { predicate, direction, type, item, count = 1, where = [] }: LinkCondition, budget: Budget): Test {
  const { at } = scope;
  const relationship = known(scope, predicate, RELATIONSHIP);
  const only = item === undefined ? undefined : known(scope, item, ENTITY);
  if (type !== undefined) known(scope, type, CLASS);
  const accepted = type === undefined ? undefined : scope.within(type);
  const nested = where.map(inner => compile(scope, inner, budget));
  // A neighbour shared by many records only needs its own conditions checked once.
  const answers = new Map<number, boolean>();
  const qualifies = (neighbour: number) => {
    if (only !== undefined && neighbour !== only || accepted && !scope.isIn(accepted, neighbour)) return false;
    if (!nested.length) return true;
    let answer = answers.get(neighbour);
    if (answer === undefined) answers.set(neighbour, answer = nested.every(test => test(neighbour).pass));
    return answer;
  };
  return record => {
    const [start, end] = scope.along(record, direction, relationship);
    let found = 0, previous = -1;
    for (let i = start; i < end; i++) {
      budget.spend();
      const neighbour = scope.neighbour(at.edges[i]);
      if (neighbour !== previous && qualifies(neighbour)) found++;
      previous = neighbour;
    }
    return { pass: count === "none" ? found === 0 : found >= count, count: found };
  };
}

function valueTest(scope: Scope, { predicate, test, value = "" }: ValueCondition, budget: Budget): Test {
  const { at } = scope;
  const attribute = known(scope, predicate, RELATIONSHIP);
  const wanted = fold(value.trim());
  const passes = (text: string) => {
    if (test === "is") return fold(text) === wanted;
    if (test === "contains") return fold(text).includes(wanted);
    const order = compare(text, value.trim());
    return test === "present" || test === "absent" || order !== undefined && (test === "from" ? order >= 0 : order <= 0);
  };
  return item => {
    let found = 0;
    for (let i = at.firstValue[item]; i < at.firstValue[item + 1]; i++) {
      budget.spend();
      if (at.valuePredicate[i] === attribute && passes(at.values[i])) found++;
    }
    return { pass: test === "absent" ? found === 0 : found > 0, count: found };
  };
}

/** Numbers by size and ISO dates by time. Undefined when the two can't be compared. */
function compare(a: string, b: string): number | undefined {
  if (a !== "" && b !== "" && Number.isFinite(Number(a)) && Number.isFinite(Number(b))) return Number(a) - Number(b);
  const date = /^\d{4}-\d{2}-\d{2}/;
  if (!date.test(a) || !date.test(b)) return undefined;
  // Compare to the precision asked for, so "to 2026-12-30" includes that whole day.
  const [x, y] = [a.slice(0, b.length), b];
  return x < y ? -1 : x > y ? 1 : 0;
}
