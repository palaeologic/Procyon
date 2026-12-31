/** Turns a question in plain words into an approved, typed one, and back. Nothing is guessed: what isn't understood is said. */
import type { Condition, Inputs, Item, LinkCondition, Outputs, RelationshipTerm, ValueCondition } from "../contract/explorer";

export type Schema = Outputs["schema"];
export type Question = Pick<Inputs["pattern"], "type" | "where">;
/** What was understood, or what wasn't. When a question could mean several things, each of them is offered. */
export type Reading = { question: Question } | Misread & { choices?: Question[] };
export interface Misread {
  problem: string;
  /** Beginnings that would be understood. */
  starts?: string[];
  /** Where something wasn't understood, with marks in place of the known names, and whether a class has to stand there. */
  lost?: { text: string; first?: true };
}

const TESTS: Record<ValueCondition["test"], string> = {
  present: "has a value", absent: "has no value", is: "is", contains: "contains", from: "is at least", to: "is at most",
};
export const VALUE_TESTS = Object.entries(TESTS) as [ValueCondition["test"], string][];

export const isLink = (condition: Condition): condition is LinkCondition => "direction" in condition;

/** Whether a relationship could start from, or lead to, records of a class. One the ontology is silent about could. */
function fitting(schema: Schema, type?: string) {
  const family = type === undefined ? [] : broader(schema, type);
  return (classes: string[]) => type === undefined || !classes.length || classes.some(one => family.includes(one));
}
export function options(schema: Schema, type?: string): { term: RelationshipTerm; direction: "out" | "in" }[] {
  const fits = fitting(schema, type);
  return schema.relationships.filter(term => !term.literal && term.links > 0).flatMap(term => [
    ...fits(term.from) ? [{ term, direction: "out" as const }] : [], ...fits(term.to) ? [{ term, direction: "in" as const }] : [],
  ]);
}
export function attributes(schema: Schema, type?: string): RelationshipTerm[] {
  const fits = fitting(schema, type);
  return schema.relationships.filter(term => term.literal && fits(term.from));
}

/** A class and every broader one. */
export function broader(schema: Schema, type: string): string[] {
  const found = [type];
  for (const id of found) for (const next of schema.classes.find(({ item }) => item.id === id)?.broader ?? []) if (!found.includes(next)) found.push(next);
  return found;
}

/** The class at the other end of a relationship, when the ontology names exactly one. */
export const farClass = (term: RelationshipTerm, direction: "in" | "out") => {
  const classes = direction === "out" ? term.to : term.from;
  return classes.length === 1 ? classes[0] : undefined;
};

/** "Recorded receptor link" already says it is a link, and "Catalogue record" that it is a record. */
export const withNoun = (label: string, noun: string, many: boolean) =>
  (new RegExp(`${noun}$`, "i").test(label) ? label : `${label} ${noun}`) + (many ? "s" : "");

/** "An Antibody", but "a Unit": by the first letter, except where it sounds different. */
const a = (name: string) => `${/^(?!uni|use|eu|one)[aeiou]/i.test(name) ? "an" : "a"} ${name}`;

/** The word before a condition, so that all of them read as one sentence: "with 2 links, and no other link, and where Status is new". */
export const joint = (where: Condition[], i: number) => i && isLink(where[i - 1]) === isLink(where[i]) ? "and" : (i ? "and " : "") + (isLink(where[i]) ? "with" : "where");
const joined = (where: Condition[], say: (one: Condition) => string, comma = "") => where.map((one, i) => `${i ? comma : ""} ${joint(where, i)} ${say(one)}`).join("");

/** One sentence that means exactly what the question asks. */
export function inWords({ type, where }: Question, schema: Schema, names: ReadonlyMap<string, string> = new Map()): string {
  const label = (id: string) => [...schema.classes, ...schema.relationships].find(({ item }) => item.id === id)?.item.label ?? names.get(id) ?? id;
  const condition = (one: Condition): string => {
    if (!isLink(one)) return `${label(one.predicate)} ${TESTS[one.test]}${one.value === undefined ? "" : ` “${one.value}”`}`;
    const { predicate, direction, type, item, count = 1, where = [] } = one;
    const many = typeof count === "number" && count > 1, name = withNoun(label(predicate), "link", many);
    const end = item ? label(item) : type ? many ? withNoun(label(type), "record", true) : a(label(type)) : "";
    const link = count === "none" ? `no ${name}` : many ? `at least ${count} ${name}` : a(name);
    return `${link}${end ? ` ${direction === "out" ? "to" : "from"} ${end}` : direction === "in" ? " from another record" : ""}${joined(where, condition)}`;
  };
  return withNoun(label(type), "record", true) + joined(where, condition, ",");
}

export const fold = (text: string) => text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** What a mark stands for. Several classes can have an attribute or a link of the same name. */
export interface Named {
  item: Item;
  ids: string[];
  /** The mark for what else the same words can mean: "markers" are a link called Markers, or records of the class Marker. */
  or?: string;
}

/** Only marks have angle brackets. Those that someone typed are stood in for by characters without a meaning, until `unmark`. */
const typed = (text: string) => text.replace(/</g, "\uE000").replace(/>/g, "\uE001");

/** Replaces every known name with a mark, longest first, so names can hold any words. */
export function markNames(input: string, schema: Schema) {
  let text = typed(input);
  const marks: Named[] = [];
  const names = new Map<string, Named & { sign: string }>();
  const add = (sign: string, item: Item) => {
    const known = names.get(sign + fold(item.label));
    if (known) known.ids.push(item.id);
    else names.set(sign + fold(item.label), { sign, item, ids: [item.id] });
  };
  schema.classes.forEach(({ item }) => add("c", item));
  schema.relationships.forEach(({ item, literal }) => add(literal ? "a" : "r", item));
  // Also for several of them: samples, antibodies, analyses. All but the last two letters stay the same, so most names can be ruled out quickly.
  const known = [...names.values()].map(named => ({ ...named, name: typed(fold(named.item.label)) })).filter(({ name }) => text.includes(name.slice(0, -2)))
    .sort((a, b) => b.name.length - a.name.length).map(named => ({ ...named, words: `${escape(named.name).replace(/y$/, "(?:y|ie)").replace(/is$/, "(?:is|es)")}(?:e?s)?` }));
  const mark = (from: number, said: string): string => {
    const { sign, item, ids } = known[from], next = known.findIndex(({ words }, i) => i > from && new RegExp(`^${words}$`, "u").test(said));
    const or = next < 0 ? {} : { or: mark(next, said) };
    return `<${sign}${marks.push({ item, ids, ...or }) - 1}>`;
  };
  known.forEach(({ words }, i) => { text = text.replace(new RegExp(`(?<![\\p{L}\\p{N}<])${words}(?![\\p{L}\\p{N}])`, "gu"), said => mark(i, said)); });
  // "Target records" means targets, also when there is a class that is itself called Record.
  return { text: text.replace(/(<c\d+>) (<c\d+>)/g, (both, first: string, second: string) =>
    /^records?$/.test(fold(marks[Number(second.slice(2, -1))].item.label)) ? first : both), marks };
}

const COUNT = "(?:(no|without(?: any| a| an)?|not any)|(?:at least|minimum(?: of)?) (\\d+)|(\\d+) or more|(?:more than|over) (\\d+)|an?|any|some)";
const LINK = new RegExp(`^(?:${COUNT} )?(?:links? |connections? )?(?:(to|from) (?:an? )?)?(<[cr]\\d+>)?(?: links?| connections?| records?)?(?: (to|from) (?:an? )?)?(<[c]\\d+>)?(?: records?)?(?: (?:via|through|using|by) (<r\\d+>)(?: links?)?)?$`);
const VALUE = /^(?:(no|without(?: any| an?)?) )?(<a\d+>)(?: (?:(has no value|is missing)|(has (?:a|any) value|exists)|(contains?|containing|includes)|(from|since|after|at least|above|is at least|starting)|(until|before|up to|at most|below|is at most)|(?:is|=|equals|of|being))(?: (.+))?)?$/;

export function interpret(input: string, schema: Schema): Reading {
  const folded = fold(input).replace(/[?.!]+$/, "").replace(/[“”"]/g, "").replace(/\s+/g, " ").trim().replace(/ (?:are there|do we have|exist)$/, "");
  const { text: marked, marks } = markNames(folded, schema);
  const at = (mark?: string) => mark === undefined ? undefined : marks[Number(mark.slice(2, -1))];
  // A question starts with a class, also when a link has the same name.
  const text = marked.replace(ANY, first => meanings(first, at).find(mark => mark.startsWith("<c")) ?? first);
  const [, start, rest] = /^(?:which|what|find|show(?: me)?|list|all|every)?(?: all| every| the)? ?(<c\d+>)(?: records?)?(?: (?:that |which |who )?(?:(?:have|has|with|having|where|whose|are|is|was|were)\b)?(.*))?$/.exec(text) ?? [];
  if (!start) return { problem: "Start with the class you are looking for.", starts: schema.classes.filter(term => term.records > 0).slice(0, 4).map(({ item }) => `Which ${withNoun(item.label, "record", true)} have `), lost: { text: marked, first: true } };
  const clauses = (rest ?? "").trim().split(/\s*(?:,\s*and\s|,|\sand\s|\sbut\s)\s*/).map(clause => clause.replace(/^(?:that |which )?(?:have|has|with|having|whose|where|are|is|was|were)\b/, "").trim()).filter(Boolean);
  const { item: { label }, ids } = at(start)!;
  const readings = ids.map(type => conditions(type, clauses, at, schema));
  // Several classes can have this name. Often the definitions leave only one, because only its records can have what is asked for.
  const possible = readings.flatMap(one => "question" in one ? [one.question] : one.choices ?? []), fitting = possible.filter(({ type, where }) => where.every(one => isLink(one) || attributes(schema, type).some(({ item }) => item.id === one.predicate)));
  const choices = fitting.length ? fitting : possible;
  if (choices.length === 1) return { question: choices[0] };
  return new Set(choices.map(({ type }) => type)).size > 1 ? { problem: `More than one class is called “${label}”. Which one do you mean?`, choices }
    : readings.find(one => "problem" in one && one.choices) ?? readings[0];
}

/** Everything that is asked of the records of one class. */
function conditions(type: string, clauses: string[], at: At, schema: Schema): Reading {
  const readings: (Condition | Condition[])[] = [];
  for (const clause of clauses) {
    const tried = meanings(clause, at).map(one => value(one, at, type, schema) ?? link(one, at, type, schema));
    const reading = tried.find(one => !("problem" in one)) ?? tried[0];
    if ("problem" in reading) return { ...reading, problem: unmark(reading.problem, at) };
    readings.push(reading);
  }
  const unclear = readings.findIndex(Array.isArray);
  if (unclear < 0) return { question: { type, where: readings as Condition[] } };
  const problem = `Several links fit “${unmark(clauses[unclear], at)}”. Which one do you mean?`;
  if (readings.filter(Array.isArray).length > 1) return { problem: problem.replace(" Which one do you mean?", " Name the link you mean.") };
  return { problem, choices: (readings[unclear] as Condition[]).map(choice => ({ type, where: readings.map(one => Array.isArray(one) ? choice : one) })) };
}
type At = (mark?: string) => Named | undefined;
const ANY = /<[car]\d+>/;
const each = (text: string, change: (mark: string) => string) => text.replace(new RegExp(ANY, "g"), change);
export const unmark = (text: string, at: At) => each(text, mark => at(mark)!.item.label).replace(/\uE000/g, "<").replace(/\uE001/g, ">");
/** The same words, first by the longest names in them, and then by what else those can mean. */
function meanings(text: string, at: At): string[] {
  const other = each(text, mark => at(mark)!.or ?? mark);
  return other === text ? [text] : [text, ...meanings(other, at)];
}

function value(clause: string, at: At, type: string, schema: Schema): ValueCondition | { problem: string } | undefined {
  const parts = VALUE.exec(clause.replace(/^an? /, ""));
  if (!parts) return undefined;
  const [, none, mark, missing, present, contains, from, to, text] = parts;
  const { item, ids } = at(mark)!;
  const predicate = attributes(schema, type).find(term => ids.includes(term.item.id))?.item.id ?? item.id;
  if (none || missing) return { predicate, test: "absent" };
  if (present || clause.endsWith(">")) return { predicate, test: "present" };
  if (!text) return { problem: `Say which value ${mark} should have.` };
  return { predicate, test: contains ? "contains" : from ? "from" : to ? "to" : "is", value: unmark(text, at) };
}

/** Why no link fits, and where the one that was named belongs. */
function missing(schema: Schema, type: string, relationship?: Named, target?: Named): string {
  const label = (id: string) => schema.classes.find(({ item }) => item.id === id)?.item.label ?? id, records = withNoun(label(type), "record", true);
  if (!relationship) return `No link in the definitions joins ${records} and ${withNoun(target!.item.label, "record", true)}.`;
  const ends = schema.relationships.filter(({ item, from, to }) => relationship.ids.includes(item.id) && from.length && to.length).map(({ from, to }) => `from ${from.map(label).join(" or ")} to ${to.map(label).join(" or ")}`);
  return `${records} have no link called “${relationship.item.label}”${target ? ` like that` : ""}.${ends.length ? ` It leads ${ends.join(", and ")}.` : ""}`;
}

/** One condition, or several when the words fit more than one relationship. */
function link(clause: string, at: At, type: string, schema: Schema): LinkCondition | LinkCondition[] | Misread {
  const parts = LINK.exec(clause);
  const unknown = { problem: `“${clause}” wasn't understood. Say it in another way, or use the menus below.`, lost: { text: clause } };
  if (!parts) return unknown;
  const [, none, least, orMore, moreThan, way, first, secondWay, second, via] = parts;
  const count = none ? "none" as const : least || orMore ? Number(least ?? orMore) : moreThan ? Number(moreThan) + 1 : 1;
  if (count !== "none" && (count < 1 || count > 1_000_000)) return { problem: "Use a number from 1 to 1,000,000." };
  const relationship = at(via) ?? (first?.startsWith("<r") ? at(first) : undefined);
  const target = at(second) ?? (first?.startsWith("<c") ? at(first) : undefined);
  const said = secondWay ?? way;
  const wanted = said === undefined ? undefined : said === "to" ? "out" : "in";
  if (!relationship && !target) return unknown;
  const leadsTo = (classes: string[], id: string) => !classes.length || classes.some(one => broader(schema, id).includes(one));
  const possible = options(schema, type).filter(({ term, direction }) => (!relationship || relationship.ids.includes(term.item.id)) && (!wanted || direction === wanted))
    .flatMap(one => (target ? target.ids.filter(id => leadsTo(one.direction === "out" ? one.term.to : one.term.from, id)) : [undefined]).map(far => ({ ...one, far })));
  // Links that the definitions tie to these classes come before ones that could join anything.
  const tied = possible.filter(({ term }) => term.from.length > 0 && term.to.length > 0);
  // Said without a direction, a link that could go either way is one that starts from these records.
  const readings = (tied.length ? tied : possible).filter(({ term, direction }, _, all) =>
    direction === "out" || !all.some(other => other.term === term && other.direction === "out")).map(({ term, direction, far }): LinkCondition => ({
    predicate: term.item.id, direction, ...(far ? { type: far } : {}), ...(count === 1 ? {} : { count }),
  }));
  if (!readings.length) return { problem: missing(schema, type, relationship, target) };
  return readings.length === 1 ? readings[0] : readings;
}
