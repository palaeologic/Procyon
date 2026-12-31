/** Reads a question in plain words, whatever it is about. Nothing is guessed: a word that isn't a name here is pointed out, with the names that it could be a part of. */
import type { ClassTerm, RelationshipTerm } from "../contract/explorer";
import { MEASURES, readCount, type Counting } from "./compare";
import { fold, interpret, markNames, withNoun, type Misread, type Question, type Schema } from "./question";

export interface Understood { question: Question; counting?: Counting; /** Asked where the records are. */ map?: true }
/** A name that someone could mean, what has that name, and the question with it. */
export interface Suggestion { name: string; about: string; words: string }
export interface Confused { problem: string; choices?: Understood[]; starts?: string[]; names?: Suggestion[] }

/** Choices that can still be read at a glance. */
const MOST = 8;
const WHERE = /^\s*where (?:are|is|were|was) (?:all )?(?:the )?/i;

/** `told` has the same names, where those that several classes share say which one it is. */
export function read(words: string, schema: Schema, told = schema): Understood | Confused {
  // "Where are the samples?" asks for all of them, on the map.
  const map = WHERE.test(words) ? { map: true as const } : {};
  const reading = readCount(words, schema) ?? interpret(words.replace(WHERE, "Which "), schema);
  if ("question" in reading) return { ...reading, ...map };
  const { problem, choices, starts, lost } = reading;
  if (choices && choices.length > MOST) return { problem: "That fits many things in the definitions. Choose with the menus below." };
  return lost && unknown(lost, words, schema, told) || { problem, starts, choices: choices?.map(one => ({ ...("question" in one ? one : { question: one }), ...map })) };
}

/** Words that questions are made of, and some that can't be read but are surely no names. */
const SMALL = new Set(`a about above after all also am an and any are as at be because been before being below between both but by can compare compared connected connection contain containing
  contains could count did do does down during each either equal equals every exactly exist exists false few fewer find following for from get give group grouped had has have having held here
  how i if in include included includes into is it its just kind least less like link linked list many matching me mean minimum missing month day year more most much my neither no none nor not
  number of on only or other our out over own per please record same share show since so some starting tell than that the their them then there these they this those through to together too true
  type class under until up us use used using value via want was we were what when where whether which while who whom whose why will with within without would yes you your`.split(/\s+/));
const WORD = /[\p{L}\p{N}][\p{L}\p{N}\p{M}]*(?:['’/.-][\p{L}\p{N}\p{M}]+)*/u;

/** Words that stand together and are no names, no numbers and no small words. `from` is the place of the first one. */
function strange(marked: string): { from: number; words: string[] }[] {
  const runs: { from: number; words: string[] }[] = [];
  let going = false;
  for (const { 0: part, index } of marked.matchAll(new RegExp(`<[car]\\d+>|${WORD.source}`, "gu"))) {
    const known = part.startsWith("<") || /^\d/.test(part) || part in MEASURES || SMALL.has(part) || SMALL.has(part.replace(/s$/, ""));
    if (!known && going) runs.at(-1)!.words.push(part);
    else if (!known) runs.push({ from: index, words: [part] });
    going = !known;
  }
  return runs;
}

type Term = ClassTerm | RelationshipTerm;
function unknown({ text, first }: NonNullable<Misread["lost"]>, words: string, schema: Schema, told: Schema): Confused | undefined {
  const [run] = strange(text);
  if (!run) return undefined;
  const classes = schema.classes.filter(({ records }) => records), links = schema.relationships.filter(({ literal, links }) => literal || links);
  // Only attributes that hold numbers or dates have an average or a largest value.
  const measured = new RegExp(`(?:${Object.keys(MEASURES).join("|")})(?: of)?(?: the)? $`).test(text.slice(0, run.from)) && links.filter(({ holds }) => holds && holds !== "text");
  const written = (said: string) => placesOf(said, words).map(([from, to]) => words.slice(from, to))[0] ?? said;
  for (let size = run.words.length; size; size--) for (let from = 0; from + size <= run.words.length; from++) {
    const said = run.words.slice(from, from + size).join(" "), classesFirst = first && namesLike(said, classes);
    const found = measured ? namesLike(said, measured) : classesFirst?.length ? classesFirst : namesLike(said, [...classes, ...links]);
    if (!found.length) continue;
    return {
      problem: `“${written(said)}” isn't a name here. ${found.length > MOST ? `It is a part of ${found.length} names. These are the closest:` : found.length > 1 ? "Do you mean one of these?" : "Do you mean this one?"}`,
      names: found.slice(0, MOST).map(terms => ({ name: terms[0].item.label, about: whatIs(terms, told), words: inPlaceOf(said, terms[0].item.label, words, schema) })),
    };
  }
  return { problem: `“${written(run.words.join(" "))}” isn't a name here. Use the names of classes, links and attributes, as they are in Definitions. If it is the name of a record, choose it with the menus below.` };
}

/** Everything whose name begins with some words, then where a word in it does, then where they are anywhere. Things with the same name stay together. */
function namesLike(said: string, terms: Term[]): Term[][] {
  // Also when someone writes about several of them: concentrations, analyses, antibodies.
  const stem = said.replace(/(?<=\p{L}{2})(?:ies|es|s)$/u, ""), found = new Map<string, { rank: number; terms: Term[] }>();
  for (const term of terms) {
    const name = fold(term.item.label), rank = name.startsWith(stem) ? 0 : name.includes(" " + stem) ? 1 : stem.length > 2 && name.includes(stem) ? 2 : 3;
    if (rank < 3) found.set(name, { rank, terms: [...found.get(name)?.terms ?? [], term] });
  }
  return [...found].sort(([a, one], [b, other]) => one.rank - other.rank || a.length - b.length || (a < b ? -1 : 1)).map(([, { terms }]) => terms);
}

/** Such as "class", or "link of Sample, Staining". */
function whatIs(terms: Term[], { classes }: Schema): string {
  const kinds = new Map<string, Set<string>>();
  for (const term of terms) {
    const kind = "records" in term ? "class" : term.literal ? "attribute" : "link", owners = "records" in term ? [] : term.from.map(id => classes.find(({ item }) => item.id === id)?.item.label ?? id);
    kinds.set(kind, new Set([...kinds.get(kind) ?? [], ...owners]));
  }
  return [...kinds].map(([kind, owners]) => owners.size ? `${kind} of ${[...owners].join(", ")}` : kind).join(" or ");
}

/** Where some words are in a question, whatever their case and their accents. */
function placesOf(said: string, words: string): [from: number, to: number][] {
  const all = [...words.matchAll(new RegExp(WORD, "gu"))], wanted = said.split(" ");
  return all.flatMap(({ index }, i) => {
    const last = all[i + wanted.length - 1];
    return last && wanted.every((word, at) => fold(all[i + at][0]) === word) ? [[index, last.index + last[0].length]] : [];
  });
}

/** The question with a name in place of what isn't one. */
function inPlaceOf(said: string, name: string, words: string, schema: Schema): string {
  const texts = placesOf(said, words).map(([from, to]) => words.slice(0, from) + name + words.slice(to));
  // The same word can also stand in a name that was understood, as in "Which cell types have a cell?".
  const left = (text: string) => strange(markNames(fold(text), schema).text).length;
  return texts.length < 2 ? texts[0] ?? words : texts.reduce((best, text) => left(text) < left(best) ? text : best);
}

/** A question that surely has an answer, and the names in it. */
export interface Example { words: string; names: string[] }
const PLACE = /^(?:decimal )?(?:lat|lng|lon)/i;

/** Examples made from this reader's own definitions. Only those are shown that are understood at once. */
export function examplesFor(schema: Schema): Example[] {
  const named = (id: string) => schema.classes.find(({ item, records }) => item.id === id && records);
  const links = schema.relationships.filter(term => !term.literal && term.links && term.from.length === 1 && named(term.from[0])).map(term => ({ ...term, each: term.links / named(term.from[0])!.records }));
  const most = (wanted: (term: typeof links[number]) => unknown, by: "links" | "each" = "links") => links.filter(wanted).sort((a, b) => b[by] - a[by])[0] as typeof links[number] | undefined;
  const from = (term: RelationshipTerm) => named(term.from[0])!.item.label, to = (term: RelationshipTerm) => named(term.to[0])!.item.label;
  const say = (names: string[], text: (names: string[]) => string): Example => ({ names, words: text(names) });

  // Where records have more links than one on average, some have at least that many. Where they have fewer, some have none.
  const several = most(({ each }) => each > 1), rare = most(({ each }) => each < 1, "each");
  const joining = most(term => term.to.length === 1 && named(term.to[0]) && term !== several) ?? several;
  const measured = schema.relationships.find(term => term.holds === "numbers" && term.from.length === 1 && named(term.from[0]) && !PLACE.test(term.item.label));
  const located = schema.relationships.find(term => term.literal && term.from.length === 1 && PLACE.test(term.item.label))?.from[0], near = most(({ to }) => to.length === 1 && to[0] === located);
  return [
    ...several ? [say([from(several), several.item.label], ([type, link]) => `Which ${withNoun(type, "record", true)} have at least ${Math.ceil(several.each)} ${withNoun(link, "link", true)}?`)] : [],
    ...rare ? [say([from(rare), rare.item.label], ([type, link]) => `Which ${withNoun(type, "record", true)} have no ${withNoun(link, "link", false)}?`)] : [],
    ...joining && joining.to.length === 1 ? [say([from(joining), to(joining)], ([type, other]) => `How many ${withNoun(type, "record", true)} per ${other}?`)] : [],
    ...measured ? [say([measured.item.label, from(measured)], ([attribute, type]) => `Average ${attribute} of ${withNoun(type, "record", true)}?`)] : [],
    ...near && schema.places ? [say([from(near)], ([type]) => `Where are the ${withNoun(type, "record", true)}?`)] : [],
  ].filter(({ words }) => "question" in read(words, schema));
}
