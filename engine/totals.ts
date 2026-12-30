import { LIMITS, type GroupKey, type Grouping, type Inputs, type Measure, type Outputs, type Totals, type Within } from "../contract/explorer.ts";
import { compare, known, matchPattern } from "./pattern.ts";
import { Stopped, type Budget } from "./run.ts";
import { RELATIONSHIP, type Scope } from "./scope.ts";
import { sortKey } from "./text.ts";

export type Holds = "numbers" | "dates" | "text";
type Question = Omit<Inputs["totals"], "limit" | "cursor">;

const NUMBER = /^([+-]?\d*)\.?(\d*)(?:e([+-]?\d{1,3}))?$/i;
const DATE = /^\d{4}-\d{2}-\d{2}/;

/** A value to add up or compare. A number is whole digits, `decimals` of them after the point, so that adding never rounds. */
export interface Reading { size: number | string; digits: bigint; decimals: number }

export function read(text: string, holds: Holds): Reading | undefined {
  if (holds === "dates") return DATE.test(text) ? { size: text, digits: 0n, decimals: 0 } : undefined;
  const [, whole, part, power = "0"] = NUMBER.exec(text.trim()) ?? [];
  const size = Number(text);
  if (whole === undefined || !/\d/.test(whole + part) || !Number.isFinite(size)) return undefined;
  return { size, digits: BigInt(whole + part), decimals: part.length - Number(power) };
}

export function plain({ size, digits, decimals }: Reading): string {
  if (typeof size === "string") return size;
  if (decimals <= 0) return String(digits * 10n ** BigInt(-decimals));
  const all = String(digits < 0n ? -digits : digits).padStart(decimals + 1, "0");
  const part = all.slice(-decimals).replace(/0+$/, "");
  return (digits < 0n ? "-" : "") + all.slice(0, -decimals) + (part && "." + part);
}

/** Values that are enough to say what an attribute holds. */
export const ENOUGH = 100;

/** What most of some values are. A stray text among numbers changes nothing. */
export function mostly(values: string[]): Holds {
  const found = { numbers: 0, dates: 0, text: 0 };
  for (const value of values) found[read(value, "numbers") ? "numbers" : read(value, "dates") ? "dates" : "text"]++;
  return found.numbers + found.dates < found.text ? "text" : found.dates > found.numbers ? "dates" : "numbers";
}

/** What each attribute holds, judged by its first hundred values. */
export function contentsOf({ at }: Scope): Map<number, Holds> {
  const seen = new Map<number, string[]>();
  at.valuePredicate.forEach((predicate, i) => {
    let found = seen.get(predicate);
    if (!found) seen.set(predicate, found = []);
    if (found.length < ENOUGH) found.push(at.values[i]);
  });
  return new Map([...seen].map(([predicate, values]) => [predicate, mostly(values)]));
}

/** The different values one record has for an attribute. Two sources that agree count once. */
export function valuesOf({ at }: Scope, item: number, attribute: number, budget?: Budget): string[] {
  const found: string[] = [];
  for (let i = at.firstValue[item]; i < at.firstValue[item + 1]; i++) {
    budget?.spend();
    if (at.valuePredicate[i] === attribute) found.push(at.values[i]);
  }
  return found.length < 2 ? found : [...new Set(found)];
}

/** Collects the numbers of one group. */
export class Tally {
  private readonly count = { records: 0, values: 0, missing: 0, unreadable: 0 };
  private sum: Reading = { size: 0, digits: 0n, decimals: 0 };
  private smallest?: Reading;
  private largest?: Reading;

  /** What one record states. */
  add(readings: (Reading | undefined)[]) {
    this.count.records++;
    if (!readings.length) this.count.missing++;
    for (const reading of readings) {
      if (!reading) { this.count.unreadable++; continue; }
      this.count.values++;
      const decimals = Math.max(this.sum.decimals, reading.decimals);
      const scaled = ({ digits, decimals: own }: Reading) => own === decimals ? digits : digits * 10n ** BigInt(decimals - own);
      this.sum = { size: 0, digits: scaled(this.sum) + scaled(reading), decimals };
      if (!this.smallest || reading.size < this.smallest.size) this.smallest = reading;
      if (!this.largest || reading.size > this.largest.size) this.largest = reading;
    }
  }

  result(holds?: Holds): Totals {
    const { count, smallest, largest } = this;
    if (!holds) return { records: count.records };
    if (!smallest || !largest) return { ...count };
    return { ...count, ...(holds === "dates" ? {} : withAverage(plain(this.sum), count.values)), smallest: plain(smallest), largest: plain(largest) };
  }
}
export const withAverage = (sum: string, values: number) => ({ sum, average: plain(read((Number(sum) / values).toPrecision(12), "numbers")!) });

/** Groups are numbers while records are counted. The first two stand for what has no key. */
const MISSING = 0, UNREADABLE = 1, FIRST = 2;
/** More than a scope can have items or values, and small enough for two of them to share one exact number. */
const SPAN = 2 ** 26;
const DAYS = { year: 4, month: 7, day: 10 };

/** Follows links from some records to the ones at the end, each once. */
function walk(scope: Scope, from: number[], hops: { predicate: number; direction: "in" | "out" }[], budget: Budget): number[] {
  for (const { predicate, direction } of hops) {
    const reached = new Set<number>();
    for (const item of from) {
      const [start, end] = scope.along(item, direction, predicate);
      for (let i = start; i < end; i++) {
        budget.spend();
        reached.add(scope.neighbour(scope.at.edges[i]));
      }
    }
    from = [...reached];
  }
  return from;
}

/** Says which groups a record belongs to for one grouping, and what each of them is called. */
class Sorter {
  readonly hops: { predicate: number; direction: "in" | "out" }[];
  private readonly texts: string[] = [];
  private readonly numbers = new Map<string, number>();
  private readonly attribute: number;
  private places?: Map<number, number>;

  constructor(private readonly scope: Scope, private readonly grouping: Grouping, private readonly budget: Budget) {
    this.hops = (grouping.along ?? []).map(({ predicate, direction }) => ({ predicate: known(scope, predicate, RELATIONSHIP), direction }));
    this.attribute = grouping.by === "value" ? known(scope, grouping.predicate, RELATIONSHIP) : -1;
  }

  /** `skip` leaves out the first links, when the caller has already followed them. */
  of(from: number, skip: number): number[] {
    const found = new Set<number>();
    for (const item of walk(this.scope, [from], this.hops.slice(skip), this.budget)) {
      if (this.grouping.by === "record") found.add(item + FIRST);
      else if (this.grouping.by === "class") for (const type of this.scope.classesOf(item)) found.add(type + FIRST);
      else for (const text of valuesOf(this.scope, item, this.attribute, this.budget)) found.add(this.number(text));
    }
    return only(found);
  }

  private number(text: string): number {
    if (this.grouping.by === "value" && this.grouping.per) {
      if (!DATE.test(text)) return UNREADABLE;
      text = text.slice(0, DAYS[this.grouping.per]);
    }
    return this.numberOf(text);
  }

  private numberOf(text: string): number {
    let number = this.numbers.get(text);
    if (number === undefined) this.numbers.set(text, number = this.texts.push(text) - 1 + FIRST);
    return number;
  }

  key(number: number): GroupKey {
    if (number < FIRST) return { none: number === MISSING ? "missing" : "unreadable" };
    return this.grouping.by === "value" ? { value: this.texts[number - FIRST] } : { item: this.scope.item(number - FIRST) };
  }

  /** The number of a group that someone names. A name of the wrong kind is no name at all. */
  find(key: Within["key"][number]): number {
    if ("none" in key) return key.none === "missing" ? MISSING : UNREADABLE;
    if (this.grouping.by === "value" ? !("value" in key) : !("item" in key)) throw new Stopped("invalid");
    if ("value" in key) return this.numberOf(key.value);
    const item = this.scope.find(key.item);
    if (item === undefined) throw new Stopped("not-found");
    return item + FIRST;
  }

  /** Numbers by size, then names in the order people expect, and what has no key at the end. */
  compare(a: number, b: number, down: boolean): number {
    if (a < FIRST || b < FIRST) return Number(a < FIRST) - Number(b < FIRST) || a - b;
    this.places ??= this.grouping.by === "value" ? inOrder(this.texts) : undefined;
    const place = (number: number) => this.places ? this.places.get(number)! : this.scope.at.rank[number - FIRST];
    return (place(a) - place(b)) * (down ? -1 : 1);
  }
}

/** A value as it is put in order: numbers by size, and then every other text. What looks alike is told apart by how it is written. */
export interface Sized { size?: number; text: string; written: string }
export const sized = (written: string): Sized => ({ size: read(written, "numbers")?.size as number | undefined, text: sortKey(written), written });
export function bySize(x: Sized, y: Sized): number {
  if ((x.size === undefined) !== (y.size === undefined)) return x.size === undefined ? 1 : -1;
  const [a, b] = x.size !== y.size ? [x.size!, y.size!] : x.size === undefined && x.text !== y.text ? [x.text, y.text] : [x.written, y.written];
  return a < b ? -1 : a > b ? 1 : 0;
}

function inOrder(texts: string[]): Map<number, number> {
  const keys = texts.map(sized);
  const order = [...texts.keys()].sort((a, b) => bySize(keys[a], keys[b]));
  return new Map(order.map((text, place) => [text + FIRST, place]));
}

/** Nothing recorded is a group of its own only for a record that has nothing else. */
function only(found: Set<number>): number[] {
  if (!found.size) return [MISSING];
  if (found.size > 1) found.delete(MISSING);
  return [...found];
}

/** Says which groups a record belongs to, for up to two groupings at once. */
class Groups {
  private readonly sorters: Sorter[];
  /** Links that both groupings start with. They are followed once, so a site keeps its own country. */
  private readonly shared: number;

  constructor(private readonly scope: Scope, by: Grouping[], private readonly budget: Budget) {
    this.sorters = by.map(grouping => new Sorter(scope, grouping, budget));
    const [one, other] = this.sorters.map(({ hops }) => hops);
    const apart = other ? one.findIndex(({ predicate, direction }, i) => other[i]?.predicate !== predicate || other[i].direction !== direction) : 0;
    this.shared = apart < 0 ? one.length : apart;
  }

  of(record: number): number[] {
    const [one, other] = this.sorters;
    if (!other) return one.of(record, 0);
    const found = new Set<number>();
    for (const item of walk(this.scope, [record], one.hops.slice(0, this.shared), this.budget)) {
      const second = other.of(item, this.shared);
      for (const a of one.of(item, this.shared)) {
        // One record with many values on both sides could fill the memory before anyone counts its groups.
        if (found.size + second.length > LIMITS.groups) throw new Stopped("budget");
        for (const b of second) found.add(a * SPAN + b);
      }
    }
    return only(found);
  }

  private parts(group: number): number[] {
    return this.sorters.length < 2 ? [group] : [Math.floor(group / SPAN), group % SPAN];
  }

  key(group: number): GroupKey[] {
    return this.parts(group).map((number, i) => this.sorters[i].key(number));
  }

  find(key: Within["key"]): number {
    return key.map((one, i) => this.sorters[i].find(one)).reduce((sum, number) => sum * SPAN + number, 0);
  }

  compare(a: number, b: number, down: boolean): number {
    const [x, y] = [this.parts(a), this.parts(b)];
    return this.sorters.reduce((order, sorter, i) => order || sorter.compare(x[i], y[i], down), 0);
  }
}

/** The records of one group, chosen by the same rules that counted them. */
export function membersOf(scope: Scope, { by, key }: Within, matches: Iterable<{ item: number; counts: number[] }>, budget: Budget) {
  if (!by.length) return [...matches];
  const groups = new Groups(scope, by, budget);
  const wanted = groups.find(key);
  return [...matches].filter(({ item }) => groups.of(item).includes(wanted));
}

/** Leaves out the groups that nobody asked for, and puts the others in order. `byKey` compares two groups by what they share. */
export function arrange<T extends { totals: Totals }>(rows: T[], { keep, order, down = false }: Pick<Question, "keep" | "order" | "down">, holds: Holds | undefined, byKey: (a: T, b: T, down: boolean) => number): T[] {
  const size = (totals: Totals, measure: Measure) => holds === "dates" && measure !== "records" ? totals[measure] : totals[measure] === undefined ? undefined : Number(totals[measure]);
  return rows.filter(({ totals }) => {
    if (!keep) return true;
    const found = totals[keep.measure], beside = found === undefined ? undefined : compare(String(found), keep.value.trim());
    return beside !== undefined && (keep.test === "from" ? beside >= 0 : beside <= 0);
  }).sort((a, b) => {
    const [x, y] = order ? [size(a.totals, order), size(b.totals, order)] : [];
    if (x !== y) return x === undefined ? 1 : y === undefined ? -1 : (x < y ? -1 : 1) * (down ? -1 : 1);
    return byKey(a, b, !order && down);
  });
}

/** Numbers about the records that answer a question. Its rows are put into words only when a page needs them. */
export function totals(scope: Scope, { type, where, of, by, keep, order, down = false }: Question, contents: Map<number, Holds>, budget: Budget) {
  const attribute = of === undefined ? undefined : known(scope, of, RELATIONSHIP);
  if (attribute === undefined && [order, keep?.measure].some(measure => measure && measure !== "records")) throw new Stopped("invalid");
  const holds = attribute === undefined ? undefined : contents.get(attribute) === "dates" ? "dates" : "numbers";
  const groups = new Groups(scope, by, budget);
  const whole = new Tally(), tallies = new Map<number, Tally>();
  let repeated = 0;
  for (const { item } of matchPattern(scope, type, where, budget)) {
    // One source may say 12 and another 12.0, which is the same number.
    const seen = new Set<number | string>();
    const readings = attribute === undefined ? [] : valuesOf(scope, item, attribute, budget).map(text => read(text, holds!))
      .filter(one => !one || !seen.has(one.size) && seen.add(one.size));
    whole.add(readings);
    if (!by.length) continue;
    const own = groups.of(item);
    if (own.length > 1) repeated++;
    for (const group of own) {
      let tally = tallies.get(group);
      if (!tally) {
        if (tallies.size === LIMITS.groups) throw new Stopped("budget");
        tallies.set(group, tally = new Tally());
      }
      tally.add(readings);
    }
  }
  const rows = arrange([...tallies].map(([group, tally]) => ({ group, totals: tally.result(holds) })), { keep, order, down }, holds, (a, b, down) => groups.compare(a.group, b.group, down));
  return {
    count: rows.length,
    page: (from: number, to: number): Outputs["totals"] => ({
      ...(holds ? { holds } : {}), whole: whole.result(holds), groups: tallies.size, repeated,
      rows: rows.slice(from, to).map(({ group, totals }) => ({ key: groups.key(group), totals })),
    }),
  };
}
