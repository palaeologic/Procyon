import { identifier } from "../contract/check.ts";
import { EQUIVALENT_CLASS, MOST_STEPS, OTHER_NAME, SUBCLASS, TYPE, type GraphEntry, type GraphFile, type Policy } from "../contract/release.ts";
import type { Note } from "../contract/explorer.ts";
import { CATEGORIES, CLASS, ENTITY, RELATIONSHIP, RULE, Scope, type Columns, type Coordinate } from "./scope.ts";
import { fold, sortKey } from "./text.ts";

/** Safe to log: it names a graph and a check, never anything from the data. */
export class UnusableRelease extends Error {}

export interface Released { entry: GraphEntry; file: GraphFile }

const ROLES = ["ontology", "records", "conclusions"];
const REASONS: readonly string[] = ["missing", "repeated", "uncertain", "limit", "contradiction", "other"] satisfies Note["reason"][];

/**
 * Builds the index for one exact set of graphs. It resolves every reference inside the
 * graph that makes it or a graph that one declares it needs, so being allowed to read
 * some other graph can never fill in evidence that is missing here.
 */
export function load(released: Released[], policy: Policy): Scope {
  const parts = [...released].sort((a, b) =>
    ROLES.indexOf(a.entry.role) - ROLES.indexOf(b.entry.role) || (a.entry.id < b.entry.id ? -1 : 1));
  const guard = contentGuard(policy);
  const names = new Names();
  const places = parts.map((part, graph) => names.add(part, graph, parts, guard));
  const facts = readFacts(parts, places, names);
  names.forgetMentions(parts, places);
  const type = Int32Array.from(names.type);
  const classes = settleClasses(parts, facts, names, type);
  const { rank, byRank } = order(names);
  const { placeOf, ...values } = readValues(parts, places, names, rank, guard);
  const columns: Columns = {
    ids: names.ids, labels: names.labels, category: Uint8Array.from(names.category),
    home: Uint16Array.from(names.home), alsoIn: names.alsoIn, type, ...classes,
    codes: names.codes, descriptions: names.descriptions,
    text: names.searchText(), rank, byRank,
    ...facts, ...indexEdges(names.ids.length, facts, rank),
    ...values,
    notes: readNotes(parts, places, names, guard), coordinates: names.coordinates,
    ...readProofs(parts, places, facts, names, placeOf),
  };
  return new Scope(parts.map(part => part.entry), columns, names.index);
}

function check(condition: unknown, part: Released | undefined, what: string): asserts condition {
  if (!condition) throw new UnusableRelease(`${part ? part.entry.id + ": " : ""}${what}`);
}

/** The publisher must already have removed this content. This refuses to show it if not. */
function contentGuard({ prohibited }: Policy) {
  const predicates = new Set(prohibited.predicates);
  const patterns = prohibited.patterns.map(pattern => new RegExp(pattern, "u"));
  return {
    term(iri: string, part: Released) {
      check(!predicates.has(iri), part, "declares a prohibited predicate");
    },
    text(text: unknown, part: Released): string {
      check(typeof text === "string" && text.length <= 4096, part, "has a text that isn't usable");
      for (const pattern of patterns) check(!pattern.test(text), part, "contains prohibited text");
      return text;
    },
  };
}
type Guard = ReturnType<typeof contentGuard>;

const GEO = "http://www.w3.org/2003/01/geo/wgs84_pos#", GEOSPARQL = "http://www.opengis.net/ont/geosparql#";
const COORDINATES = new Map<string, Coordinate>([
  [GEO + "lat", "latitude"], [GEO + "long", "longitude"], [GEO + "location", "geometry"],
  [GEOSPARQL + "asWKT", "point"], [GEOSPARQL + "hasGeometry", "geometry"], [GEOSPARQL + "hasDefaultGeometry", "geometry"],
  ...["http", "https"].flatMap((scheme): [string, Coordinate][] =>
    [[scheme + "://schema.org/latitude", "latitude"], [scheme + "://schema.org/longitude", "longitude"], [scheme + "://schema.org/geo", "geometry"]]),
]);
/** Standard terms, or an attribute that is plainly called latitude or longitude, as an export from a database has it. */
export function coordinateOf(iri: string, label: string): Coordinate | undefined {
  const [, latitude, longitude] = /^(?:decimal )?(?:(lat|latitude)|(lng|lon|long|longitude))$/i.exec(label.trim()) ?? [];
  return COORDINATES.get(iri) ?? (latitude ? "latitude" : longitude ? "longitude" : undefined);
}

/** Every item in the scope. The first graph that declares one gives it its label. */
class Names {
  readonly ids: string[] = [];
  readonly labels: string[] = [];
  readonly category: number[] = [];
  readonly home: number[] = [];
  readonly type: number[] = [];
  readonly alsoIn = new Map<number, number[]>();
  readonly codes = new Map<number, string>();
  readonly descriptions = new Map<number, string>();
  readonly coordinates = new Map<number, Coordinate>();
  readonly index = new Map<string, number>();
  private readonly aliases = new Map<number, string[]>();
  /** What every graph but the first calls an item that several declare. */
  private readonly called = new Map<number, { graph: number; label: string }[]>();

  /** Returns, for each position in the graph's `terms`, the item it means. */
  add(part: Released, graph: number, parts: Released[], guard: Guard): Int32Array {
    const { entry, file } = part;
    const declared = file.labels.length;
    const ontology = entry.role === "ontology";
    check(file.v === 1 && declared <= file.terms.length && declared === entry.counts.items, part, "has the wrong size");
    check(entry.role !== "conclusions" || declared === 0, part, "declares items among its conclusions");
    check(file.types.length === (ontology ? 0 : declared), part, "has the wrong number of classes");
    const place = new Int32Array(file.terms.length);
    for (let t = 0; t < declared; t++) {
      const id = file.terms[t];
      check(identifier(id), part, "has an identifier that isn't opaque");
      const category = ontology ? CATEGORIES.indexOf(file.categories![t]) : ENTITY;
      check(ontology ? category > ENTITY : true, part, "has a term of an unknown kind");
      if (ontology) guard.term(file.iris![t], part);
      place[t] = this.declare(id, guard.text(file.labels[t], part), category, graph, part);
      const coordinate = category === RELATIONSHIP ? coordinateOf(file.iris![t], file.labels[t]) : undefined;
      if (coordinate) this.coordinates.set(place[t], coordinate);
    }
    const needed = entry.requires.map(({ id }) => parts.findIndex(other => other.entry.id === id));
    for (let t = declared; t < file.terms.length; t++) {
      const item = this.index.get(file.terms[t]);
      check(item !== undefined && needed.some(other => this.declares(other, item)), part,
        "mentions a term that neither it nor its ontology declares");
      place[t] = item;
    }
    for (let t = 0; t < file.types.length; t++) {
      const position = file.types[t];
      if (position === -1) continue;
      const type = place[position];
      check(this.category[type] === CLASS, part, "gives a record a class that isn't one");
      if (this.type[place[t]] === -1) this.type[place[t]] = type;
    }
    for (const [texts, target] of [[file.codes, this.codes], [file.descriptions, this.descriptions]] as const) {
      for (const [t, text] of Object.entries(texts)) {
        const item = place[Number(t)];
        check(Number(t) < declared && item !== undefined, part, "describes an item it doesn't declare");
        if (!target.has(item)) target.set(item, guard.text(text, part));
      }
    }
    for (const [t, predicate, name] of file.values) if (file.terms[predicate] === OTHER_NAME) append(this.aliases, place[t], name);
    return place;
  }

  private declare(id: string, label: string, category: number, graph: number, part: Released): number {
    const known = this.index.get(id);
    if (known === undefined) {
      const item = this.ids.push(id) - 1;
      this.index.set(id, item);
      this.labels.push(label);
      this.category.push(category);
      this.home.push(graph);
      this.type.push(-1);
      return item;
    }
    // One identifier means one thing. Approximate matches are links between two items.
    check(this.category[known] === category && !this.declares(graph, known), part, "reuses an identifier");
    append(this.alsoIn, known, graph);
    append(this.called, known, { graph, label });
    if (this.labels[known] !== label) append(this.aliases, known, label);
    return known;
  }

  /**
   * A graph has to name each record that it links to, also when only another graph says something
   * about it. That alone makes it no source of the record, so it isn't shown and counted as one.
   */
  forgetMentions(parts: Released[], places: Int32Array[]) {
    if (!this.alsoIn.size) return;
    const says = new Set<number>();
    parts.forEach(({ file: { facts, values, codes, descriptions } }, graph) => {
      const note = (term: number) => {
        const item = places[graph][term];
        if (this.alsoIn.has(item)) says.add(item * parts.length + graph);
      };
      for (let i = 0; i < facts.length; i += 3) note(facts[i]);
      for (const [term] of values) note(term);
      for (const texts of [codes, descriptions]) for (const term of Object.keys(texts)) note(Number(term));
    });
    for (const [item, others] of this.alsoIn) {
      const [first, ...more] = [this.home[item], ...others].filter(graph => says.has(item * parts.length + graph));
      if (first === undefined) continue;
      if (first !== this.home[item]) {
        append(this.aliases, item, this.labels[item]);
        this.labels[item] = this.called.get(item)!.find(({ graph }) => graph === first)!.label;
        this.home[item] = first;
      }
      if (more.length) this.alsoIn.set(item, more);
      else this.alsoIn.delete(item);
    }
  }

  private declares(graph: number, item: number) {
    return this.home[item] === graph || !!this.alsoIn.get(item)?.includes(graph);
  }

  searchText(): string[] {
    return this.labels.map((label, item) => {
      const more = [this.codes.get(item), ...this.aliases.get(item) ?? []].filter(text => text !== undefined);
      return fold([label, ...more].join("\n"));
    });
  }
}

function append<K, V>(map: Map<K, V[]>, key: K, value: V) {
  const values = map.get(key);
  if (values) values.push(value);
  else map.set(key, [value]);
}

type Facts = Pick<Columns, "subject" | "predicate" | "object" | "source"> & { base: number[] };

function readFacts(parts: Released[], places: Int32Array[], names: Names): Facts {
  const total = parts.reduce((sum, { file }) => sum + file.facts.length / 3, 0);
  check(Number.isInteger(total) && total < 2 ** 31, undefined, "The release has an unusable number of facts");
  const [subject, predicate, object] = [new Int32Array(total), new Int32Array(total), new Int32Array(total)];
  const source = new Uint16Array(total);
  const base: number[] = [];
  let row = 0;
  parts.forEach((part, graph) => {
    const { entry, file: { facts } } = part;
    const place = places[graph];
    check(facts.length / 3 === entry.counts.facts, part, "has the wrong number of facts");
    base.push(row);
    let [ps, pp, po] = [-1, -1, -1];
    for (let i = 0; i < facts.length; i += 3, row++) {
      const [ls, lp, lo] = [facts[i], facts[i + 1], facts[i + 2]];
      check((ls - ps || lp - pp || lo - po) > 0, part, "repeats a fact, or lists facts out of order");
      [ps, pp, po] = [ls, lp, lo];
      const [s, p, o] = [place[ls], place[lp], place[lo]];
      check(s !== undefined && p !== undefined && o !== undefined && names.category[p] === RELATIONSHIP, part,
        "has a fact that points nowhere");
      const terms = entry.role === "ontology";
      const isType = names.ids[p] === TYPE;
      check(terms ? names.category[s] !== ENTITY && names.category[o] !== ENTITY
        : names.category[s] === ENTITY && names.category[o] === (isType ? CLASS : ENTITY), part,
      "mixes records with definitions");
      subject[row] = s;
      predicate[row] = p;
      object[row] = o;
      source[row] = graph;
    }
  });
  return { subject, predicate, object, source, base };
}

/**
 * Which class to show for each record, and which others it belongs to besides broader ones. A
 * class that a rule worked out is shown when the source gives none, or only a broader one.
 */
function settleClasses(parts: Released[], { subject, predicate, object, source }: Facts, names: Names, type: Int32Array) {
  const [isType, subclass, equivalent] = [TYPE, SUBCLASS, EQUIVALENT_CLASS].map(id => names.index.get(id));
  const wider = new Map<number, number[]>();
  const known = new Map<number, Set<number>>();
  /** A class and every broader one. */
  const broader = (item: number) => {
    let found = known.get(item);
    if (!found) {
      known.set(item, found = new Set([item]));
      for (const next of found) for (const one of wider.get(next) ?? []) found.add(one);
    }
    return found;
  };
  const candidates = new Map<number, { type: number; calculated: boolean }[]>();
  // Definitions come first, so all of them are known when the first record does.
  for (let row = 0; row < subject.length; row++) {
    const [s, p, o] = [subject[row], predicate[row], object[row]];
    if (p === subclass || p === equivalent) append(wider, s, o);
    if (p === equivalent) append(wider, o, s);
    if (p !== isType || names.category[s] !== ENTITY || type[s] >= 0 && broader(type[s]).has(o)) continue;
    append(candidates, s, { type: o, calculated: parts[source[row]].entry.role === "conclusions" });
  }
  const typeCalculated = new Set<number>(), moreTypes = new Map<number, number[]>();
  // Many records share the same few combinations.
  const combinations = new Map<string, number[]>();
  for (const [record, found] of candidates) {
    const narrower = found.filter(one => type[record] < 0 || broader(one.type).has(type[record]));
    if (narrower.length) {
      const best = narrower.reduce((best, next) => broader(next.type).size > broader(best.type).size ? next : best);
      type[record] = best.type;
      if (best.calculated) typeCalculated.add(record);
    }
    const others = found.map(one => one.type).filter((one, i, all) => !broader(type[record]).has(one) && all.indexOf(one) === i &&
      !all.some(other => broader(other).has(one) && !broader(one).has(other)));
    const key = others.join();
    if (key && !combinations.has(key)) combinations.set(key, others);
    if (key) moreTypes.set(record, combinations.get(key)!);
  }
  return { typeCalculated, moreTypes };
}

function order({ ids, labels }: Names) {
  const keys = labels.map(sortKey);
  const byRank = Uint32Array.from(ids.keys()).sort((a, b) =>
    keys[a] < keys[b] ? -1 : keys[a] > keys[b] ? 1 : ids[a] < ids[b] ? -1 : 1);
  const rank = new Uint32Array(ids.length);
  byRank.forEach((item, place) => { rank[item] = place; });
  return { rank, byRank };
}

/**
 * Sorts both ends of every fact with three stable counting passes, least important key
 * first. Facts start out in graph order, so recorded evidence stays ahead of calculated.
 */
function indexEdges(items: number, { subject, predicate, object }: Facts, rank: Uint32Array) {
  const count = subject.length * 2;
  let edges = Uint32Array.from({ length: count }, (_, i) => i);
  const owner = (edge: number) => edge & 1 ? object[edge >>> 1] : subject[edge >>> 1];
  const neighbour = (edge: number) => rank[edge & 1 ? subject[edge >>> 1] : object[edge >>> 1]];
  edges = countingSort(edges, items, neighbour).sorted;
  edges = countingSort(edges, items * 2, edge => (edge & 1) * items + rank[predicate[edge >>> 1]]).sorted;
  const { sorted, first } = countingSort(edges, items, owner);
  return { edges: sorted, firstEdge: first };
}

function countingSort(rows: Uint32Array<ArrayBuffer>, buckets: number, key: (row: number) => number) {
  const first = new Uint32Array(buckets + 1);
  for (const row of rows) first[key(row) + 1]++;
  for (let i = 0; i < buckets; i++) first[i + 1] += first[i];
  const next = first.slice();
  const sorted = new Uint32Array(rows.length);
  for (const row of rows) sorted[next[key(row)]++] = row;
  return { sorted, first };
}

function readValues(parts: Released[], places: Int32Array[], names: Names, rank: Uint32Array, guard: Guard) {
  const total = parts.reduce((sum, { file }) => sum + file.values.length, 0);
  const [owner, predicates, sources] = [new Int32Array(total), new Int32Array(total), new Uint16Array(total)];
  const texts: string[] = [], datatypes: string[] = [], languages: string[] = [];
  // Values such as a status repeat on most records. Keep one copy of each.
  const copies = new Map<string, string>();
  const single = (text: string) => copies.get(text) ?? (copies.set(text, text), text);
  const base: number[] = [];
  let row = 0;
  parts.forEach((part, graph) => {
    base.push(row);
    check(part.file.values.length === part.entry.counts.values, part, "has the wrong number of values");
    check(part.entry.role !== "conclusions" || part.file.values.length === 0, part, "calculates a value");
    for (const [s, p, value, datatype, language] of part.file.values) {
      const [item, predicate] = [places[graph][s], places[graph][p]];
      check(item !== undefined && predicate !== undefined && names.category[predicate] === RELATIONSHIP, part,
        "has a value that belongs to nothing");
      owner[row] = item;
      predicates[row] = predicate;
      sources[row++] = graph;
      texts.push(single(guard.text(value, part)));
      datatypes.push(single(datatype));
      languages.push(single(language));
    }
  });
  const rows = Uint32Array.from({ length: total }, (_, i) => i);
  const byPredicate = countingSort(rows, names.ids.length, i => rank[predicates[i]]).sorted;
  const { sorted, first } = countingSort(byPredicate, names.ids.length, i => owner[i]);
  const pick = (column: string[]) => Array.from(sorted, i => column[i]);
  const placed = new Uint32Array(total);
  sorted.forEach((i, place) => { placed[i] = place; });
  return {
    /** Where the value with this number in one graph's file has ended up. */
    placeOf: (graph: number, number: number) => placed[base[graph] + number],
    firstValue: first, valuePredicate: Int32Array.from(sorted, i => predicates[i]),
    valueSource: Uint16Array.from(sorted, i => sources[i]),
    values: pick(texts), datatypes: pick(datatypes), languages: pick(languages),
  };
}

function readNotes(parts: Released[], places: Int32Array[], names: Names, guard: Guard) {
  const notes: Columns["notes"] = new Map();
  parts.forEach((part, graph) => {
    check(part.file.notes.length === part.entry.counts.notes, part, "has the wrong number of notes");
    for (const [about, reason, text] of part.file.notes) {
      const item = places[graph][about];
      check(item !== undefined && REASONS.includes(reason), part, "has a note about nothing");
      append(notes, item, { graph, reason, text: guard.text(text, part) });
    }
  });
  return notes;
}

/** Turns each proof's local numbers into positions in this scope, and refuses one with a gap or a circle. */
function readProofs(parts: Released[], places: Int32Array[], { base, subject }: Facts, names: Names, valueAt: (graph: number, number: number) => number) {
  const firstConclusion = parts.findIndex(({ entry }) => entry.role === "conclusions");
  const firstProof = firstConclusion < 0 ? subject.length : base[firstConclusion];
  const rules = new Int32Array(subject.length - firstProof);
  const firstPremise = new Uint32Array(rules.length + 1);
  const premises: number[] = [];
  let row = 0;
  parts.forEach((part, graph) => {
    const { entry, file } = part;
    if (entry.role !== "conclusions") return check(!file.proofs, part, "has proofs for original facts");
    check(file.proofs?.length === file.facts.length / 3 && identifierLike(entry.reasoner), part,
      "has a conclusion without a proof");
    const needs = entry.requires.map(({ id }) => parts.findIndex(other => other.entry.id === id));
    const [records, [ontology, ...others]] = (["records", "ontology"] as const).map(role =>
      needs.filter(other => parts[other]?.entry.role === role));
    check(records.length > 0 && ontology !== undefined && !others.length && new Set(needs).size === records.length + 1, part, "needs record graphs and one ontology");
    check(records.every(other => parts[other].entry.audience === entry.audience), part, "rests on another audience");
    // Statements are numbered through: the facts and then the values of each record graph, and at the end the conclusions.
    let all = 0;
    const ranges = records.map(graph => {
      const { facts, values } = parts[graph].entry.counts, first = all;
      all += facts + values;
      return { graph, first, values: first + facts, end: all };
    });
    for (const [rule, statements, definitions, steps = 1] of file.proofs) {
      check(names.category[places[graph][rule]] === RULE, part, "has a proof without a rule");
      // A rule of the ontology's own can hold everything there is to say. A standard one can't.
      check(statements.length > 0 || definitions.length === 0, part, "has an incomplete proof");
      rules[row] = places[graph][rule];
      let sum = 1;
      for (const number of statements) {
        const from = number >= 0 ? ranges.find(({ end }) => number < end) : undefined;
        if (from) premises.push(number < from.values ? base[from.graph] + number - from.first : -1 - valueAt(from.graph, number - from.values));
        else {
          const conclusion = file.proofs[number - all];
          check(conclusion, part, "has a proof with a gap");
          premises.push(base[graph] + number - all);
          sum += conclusion[3] ?? 1;
        }
      }
      // Every premise then has fewer steps than what follows from it, so no proof runs in a circle.
      check(steps === sum && steps <= MOST_STEPS, part, "has a proof with the wrong number of steps");
      for (const position of definitions) {
        check(position >= 0 && position < parts[ontology].entry.counts.facts, part, "has a proof with a gap");
        premises.push(base[ontology] + position);
      }
      firstPremise[++row] = premises.length;
    }
  });
  return { firstProof, rules, premises: Int32Array.from(premises), firstPremise };
}

const identifierLike = (value: unknown) => typeof value === "string" && /^[A-Za-z0-9._-]{1,32}$/.test(value);
