/** Puts into words what to count or compare, and reads it from words. Like question.ts, it never guesses. */
import { LIMITS, type Grouping, type Hop, type Inputs, type Measure } from "../contract/explorer";
import { attributes, broader, farClass, fold, interpret, inWords, markNames, options, unmark, withNoun, type Misread, type Named, type Question, type Schema } from "./question";

/** What to say about the records of a question. Every measure but `records` is about the attribute `of`. */
export interface Counting {
  measure: Measure;
  of?: string;
  by: Grouping[];
  keep?: Inputs["totals"]["keep"];
  /** Set once someone has chosen it. */
  order?: Measure | "name";
  down?: boolean;
}
export type Counted = { question: Question; counting: Counting };
export type CountReading = Counted | Misread & { choices?: Counted[] };

const termOf = (schema: Schema, id: string) => schema.relationships.find(({ item }) => item.id === id);
const labelOf = (schema: Schema, id: string) => [...schema.classes, ...schema.relationships].find(({ item }) => item.id === id)?.item.label ?? id;
export const holdsDates = (schema: Schema, id?: string) => id !== undefined && termOf(schema, id)?.holds === "dates";

/** The class that some links lead to, when the definitions name exactly one for each. */
export function classAt(schema: Schema, type: string | undefined, along: Hop[]): string | undefined {
  return along.reduce<string | undefined>((_, { predicate, direction }) => {
    const term = termOf(schema, predicate);
    return term && farClass(term, direction);
  }, type);
}

/** Heading of a column of groups, such as "Site" or "Month of Taken on". */
export function groupName(grouping: Grouping, schema: Schema, question: Question): string {
  const { by, along = [] } = grouping, end = along.length ? classAt(schema, undefined, along) : question.type;
  if (by === "record") return end ? labelOf(schema, end) : labelOf(schema, along.at(-1)!.predicate);
  const own = by === "class" ? "Class" : `${grouping.per ? `${grouping.per[0].toUpperCase()}${grouping.per.slice(1)} of ` : ""}${labelOf(schema, grouping.predicate)}`;
  return along.length ? `${own} of the ${end ? labelOf(schema, end) : "linked record"}` : own;
}

const PLAIN: Record<Measure, string> = { records: "Records", sum: "Sum", average: "Average", smallest: "Smallest", largest: "Largest" };
/** The name of a number, such as "Sum of Volume". Dates are early or late instead of small or large. */
export function measureName(measure: Measure, dates = false, attribute?: string): string {
  const name = dates && measure === "smallest" ? "Earliest" : dates && measure === "largest" ? "Latest" : PLAIN[measure];
  return attribute && measure !== "records" ? `${name}${measure === "sum" ? " of" : ""} ${attribute}` : name;
}

/** One sentence that means exactly what is counted, with the links it follows. */
export function countInWords({ question, counting: { measure, of, by, keep } }: Counted, schema: Schema, names?: ReadonlyMap<string, string>): string {
  const dates = holdsDates(schema, of);
  const group = (grouping: Grouping) => {
    const name = groupName(grouping, schema, question), links = (grouping.along ?? []).map(({ predicate, direction }) => labelOf(schema, predicate) + (direction === "in" ? " from another record" : ""));
    const small = grouping.by === "class" || grouping.by === "value" && grouping.per ? name[0].toLowerCase() + name.slice(1) : name;
    // A link that is called like the class it leads to needn't be named as well. After the name of a class there can be its source.
    const same = links.length === 1 && (name === links[0] || name.startsWith(links[0] + " ("));
    return `${small}${links.length && !same ? ` (${links.join(", then ")})` : ""}`;
  };
  const what = of ? measureName(measure, dates, labelOf(schema, of)) : "Number";
  const kept = keep && ` Only groups with ${keep.test === "from" ? "at least" : "at most"} ${keep.value} ${keep.measure === "records" ? "records" : `as their ${measureName(keep.measure, dates).toLowerCase()}`}.`;
  return `${what} of ${inWords(question, schema, names)}${by.length ? `, for each ${by.map(group).join(" and each ")}` : ""}.${kept ?? ""}`;
}

/** Something to start with, so there is a table to change: a linked record first, then a date by month, then an attribute. */
export function usualGroup(schema: Schema, type: string, taken: Grouping[] = []): Grouping {
  const links = options(schema, type).filter(({ term, direction }) => direction === "out" && farClass(term, direction));
  const own = attributes(schema, type).filter(({ holds }) => holds), dates = own.filter(({ holds }) => holds === "dates"), text = own.filter(({ holds }) => holds === "text");
  const record = links.map(({ term, direction }): Grouping => ({ by: "record", along: [{ predicate: term.item.id, direction }] }));
  const month = dates.map(({ item }): Grouping => ({ by: "value", predicate: item.id, per: "month" }));
  const value = text.map(({ item }): Grouping => ({ by: "value", predicate: item.id }));
  const free = [...taken.length ? [month, record] : [record, month], value].flat().filter(one => !taken.some(other => JSON.stringify(other) === JSON.stringify(one)));
  return free[0] ?? { by: "class" };
}

/** Dates, numbers and pairs read best by name, and everything else with the largest number first. */
export function orderOf({ measure, by, order, down }: Counting, schema: Schema): { order: Measure | "name"; down: boolean } {
  const [first, second] = by, byName = second || first?.by === "value" && ["dates", "numbers"].includes(termOf(schema, first.predicate)?.holds ?? "");
  return order ? { order, down: !!down } : byName ? { order: "name", down: false } : { order: measure, down: true };
}

export function toInput({ question, counting }: Counted, schema: Schema): Inputs["totals"] {
  const { of, by, keep } = counting, { order, down } = orderOf(counting, schema);
  return { ...question, by, ...(of ? { of } : {}), ...(keep?.value ? { keep } : {}), ...(by.length && order !== "name" ? { order } : {}), ...(by.length && down ? { down } : {}) };
}

const JOINED = "(?:per|by|grouped by|for (?:each|every)|in (?:each|every)|at (?:each|every)|each)";
const TERM = "(?:(?:the )?(?:(year|month|day)(?: of (<a\\d+>))?|(class|kind|type)|(<[car]\\d+>)(?: of (?:the |an? )?(<c\\d+>))?))";
const TAIL = new RegExp(`^(?:(.*?) )?${JOINED} ${TERM}(?:(?:,| and|, and) (?:${JOINED} )?${TERM})?$`);
const HEAD = /^(?:what (?:is|are) |show(?: me)? )?(?:the )?(?:(how many|number of|count(?: of)?)|(average|mean|total|sum|smallest|lowest|minimum|earliest|largest|highest|maximum|latest)(?: of)?(?: the)? (<[acr]\d+>)(?= |$))(?: (?:of|for|in) (?:all |the )?)? ?(.*)$/;
export const MEASURES: Record<string, Measure> = {
  average: "average", mean: "average", total: "sum", sum: "sum", smallest: "smallest", lowest: "smallest", minimum: "smallest", earliest: "smallest",
  largest: "largest", highest: "largest", maximum: "largest", latest: "largest",
};

/** Reads questions such as "How many samples per site?". Undefined when it isn't about counting at all. */
export function readCount(input: string, schema: Schema): CountReading | undefined {
  const folded = fold(input).replace(/[?.!]+$/, "").replace(/[“”"]/g, "").replace(/\s+/g, " ").trim();
  // A link called "Of sample" would swallow part of "the number of samples".
  const { text: marked, marks } = markNames(folded, { ...schema, relationships: schema.relationships.filter(({ item }) => !/^(?:of|in|for|by|per|at) /i.test(item.label)) });
  const at = (mark?: string) => mark === undefined ? undefined : marks[Number(mark.slice(2, -1))];
  const text = marked.replace(/^(how many <[cr]\d+>)(?: records?)? (?:do|does) (?:each|every|an?) (<c\d+>) have$/, "$1 per $2");
  const [, counts, word, about, rest = text] = HEAD.exec(text) ?? [];
  const [, before, ...groups] = TAIL.exec(rest) ?? [undefined, rest];
  if (!counts && !word && !groups.length) return undefined;
  const main = (before ?? "").trim();
  const measure = word ? MEASURES[word] : "records";

  const attribute = at(about);
  if (attribute && !about!.startsWith("<a")) return { problem: `“${attribute.item.label}” has no numbers of its own, so there is no ${word} of it. Name an attribute that has.` };
  let questions: Question[];
  if (main) {
    const reading = interpret(`Which ${unmark(main, at)}`, schema);
    if ("problem" in reading && !reading.choices) return { problem: reading.problem, lost: reading.lost };
    questions = "problem" in reading ? reading.choices! : [reading.question];
  } else {
    // "Average dilution per isotype" doesn't say whose dilution, but the definitions may.
    const owners = new Set(attribute?.ids.flatMap(id => termOf(schema, id)!.from));
    if (!owners.size) return { problem: "Say which records to count, for example “How many … per …”." };
    questions = [...owners].map(type => ({ type, where: [] }));
  }

  /** Everything that the words can mean for these records, or why they can't be counted like that. */
  const count = (question: Question): Counted[] | { problem: string } => {
    const records = withNoun(labelOf(schema, question.type), "record", true), of = attribute && attributes(schema, question.type).find(({ item }) => attribute.ids.includes(item.id));
    if (attribute && !of) return { problem: `“${attribute.item.label}” isn't an attribute of ${records}.` };
    if (of?.holds === "text" || of?.holds === "dates" && (measure === "sum" || measure === "average")) {
      return { problem: `“${of.item.label}” holds ${of.holds}, so there is no ${measure} of it.` };
    }
    let ways: Grouping[][] = [[]];
    for (let i = 0; i < groups.length; i += 5) {
      const [per, date, own, mark, owner] = groups.slice(i, i + 5);
      if (!per && !own && !mark) continue;
      const near = own ? [{ by: "class" as const }] : nearest(schema, question.type, at(mark ?? date), at(owner), per as "month" | undefined), said = mark ?? date;
      if (!near.length) return { problem: said ? `Nothing near ${records} fits “${unmark(said, at)}”.` : `${records} have no date of their own. Say which one, for example “per ${per} of …”.` };
      ways = ways.flatMap(way => near.map(one => [...way, one]));
    }
    return ways.map(by => ({ question, counting: { measure, by, ...(of ? { of: of.item.id } : {}) } }));
  };
  const tried = questions.map(count), found = tried.flatMap(one => "problem" in one ? [] : one);
  // Of several classes with the same name, those that can't be counted like that aren't meant.
  if (!found.length) return tried.find(one => "problem" in one);
  if (found.length === 1) return found[0];
  return { problem: "That fits more than one thing in the definitions. Which one do you mean?", choices: found };
}

/**
 * Ways from a class to something that was named, by the fewest links. A longer way may exist,
 * and the sentence that is shown says which one was taken.
 */
function nearest(schema: Schema, type: string, wanted?: Named, owner?: Named, per?: "year" | "month" | "day"): Grouping[] {
  const isA = (type: string, named: Named) => broader(schema, type).some(one => named.ids.includes(one));
  let edge: { type: string; along: Hop[] }[] = [{ type, along: [] }];
  const seen = new Set<string>();
  // A month without the name of a date can only mean a date of the records themselves.
  for (let steps = 0; steps <= (wanted ? LIMITS.along : 0) && edge.length <= 1000; steps++) {
    const links = edge.flatMap(({ type, along }) => options(schema, type).filter(({ term }) => term.from.length && term.to.length)
      .map(({ term, direction }) => ({ term, type: farClass(term, direction), along: [...along, { predicate: term.item.id, direction }] })));
    const found = edge.flatMap(({ type, along }): Grouping[] => {
      if (owner && !isA(type, owner)) return [];
      if (along.length && wanted && isA(type, wanted)) return [{ by: "record", along }];
      return attributes(schema, type).filter(({ item, holds }) => (wanted ? wanted.ids.includes(item.id) : holds === "dates") && (!per || holds === "dates"))
        .map(({ item }) => ({ by: "value", predicate: item.id, ...(along.length ? { along } : {}), ...(per ? { per } : {}) }));
    });
    // A link that is named itself leads to the records at its end.
    if (steps < LIMITS.along) found.push(...links.filter(({ term }) => wanted?.ids.includes(term.item.id)).map(({ along }): Grouping => ({ by: "record", along })));
    if (found.length) return found;
    for (const one of edge) seen.add(one.type);
    edge = links.flatMap(({ type, along }) => type && !seen.has(type) ? [{ type, along }] : []);
  }
  return [];
}

/** Reads well at a glance. The export and the tooltip have every digit. */
export function shortNumber(text: string): string {
  const size = Math.abs(Number(text));
  if (size >= 1e15 || size > 0 && size < 1e-4) return Number(text).toLocaleString("en-GB", { notation: "scientific", maximumSignificantDigits: 5 });
  return Number(text).toLocaleString("en-GB", size >= 1000 ? { maximumFractionDigits: 2 } : { maximumSignificantDigits: 5 });
}

/** A date or part of one, in words. Anything else stays as it was written. */
export function dateInWords(text: string): string {
  const [, year, month, day] = /^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?/.exec(text) ?? [];
  const time = Date.parse(`${year}-${month ?? "01"}-${day ?? "01"}T00:00:00Z`);
  if (!year || Number.isNaN(time)) return text;
  const clock = /T(\d{2}:\d{2})/.exec(text)?.[1];
  return new Date(time).toLocaleDateString("en-GB", { timeZone: "UTC", year: "numeric", ...(month ? { month: "long" } : {}), ...(day ? { day: "numeric" } : {}) }) + (clock ? `, ${clock}` : "");
}
