import type { Category, Direction, Fact, Graph, Item, Kind, Literal, Note } from "../contract/explorer.ts";
import { EQUIVALENT_CLASS, SUBCLASS, type GraphEntry } from "../contract/release.ts";
import { digest } from "./digest.ts";

export const CATEGORIES: readonly Category[] = ["entity", "class", "relationship", "rule"];
export const ENTITY = 0, CLASS = 1, RELATIONSHIP = 2, RULE = 3;

/**
 * Everything one exact set of graphs contains, in flat columns. A row is addressed by its
 * position. An edge is a fact seen from one end: the fact's position times two, plus one
 * when it arrives instead of leaves.
 */
export interface Columns {
  ids: string[];
  labels: string[];
  category: Uint8Array;
  /** The graph that names an item, and any others that declare it too. */
  home: Uint16Array;
  alsoIn: Map<number, number[]>;
  /** The class to show for a record, or -1. */
  type: Int32Array;
  typeCalculated: Set<number>;
  /** Further classes of the few records whose classes aren't all broader than that one. */
  moreTypes: Map<number, number[]>;
  codes: Map<number, string>;
  descriptions: Map<number, string>;
  /** Folded text for search, and each item's place in label order. */
  text: string[];
  rank: Uint32Array;
  byRank: Uint32Array;

  subject: Int32Array;
  predicate: Int32Array;
  object: Int32Array;
  source: Uint16Array;
  /** An item's edges, by direction, relationship label, neighbour label, then evidence. */
  firstEdge: Uint32Array;
  edges: Uint32Array;

  /** Literal statements, grouped by subject. */
  firstValue: Uint32Array;
  valuePredicate: Int32Array;
  valueSource: Uint16Array;
  values: string[];
  datatypes: string[];
  languages: string[];

  notes: Map<number, { graph: number; reason: Note["reason"]; text: string }[]>;

  /** Relationships that say where a record is, by the vocabulary they come from or by their name. */
  coordinates: Map<number, Coordinate>;

  /**
   * Proofs of the facts from `firstProof` on: a rule, and a run in `premises`. A premise is the
   * position of a fact, or that of a value as a negative number, from -1 down.
   */
  firstProof: number;
  rules: Int32Array;
  premises: Int32Array;
  firstPremise: Uint32Array;
}

/** A `point` holds both coordinates in one text, and a `geometry` link leads to a record that has them. */
export type Coordinate = "latitude" | "longitude" | "point" | "geometry";

/** Names the exact versions of these graphs, in whatever order they come. */
export const snapshotOf = (graphs: GraphEntry[]) => digest(graphs.map(g =>
  [g.id, g.origin, g.version, g.sourceAt, g.releasedAt, g.staleAt, g.sha256].join("\n")).sort().join("\n\n"));

/** One reader's whole world. Nothing outside these graphs is in memory here. */
export class Scope {
  readonly snapshot: string;
  private readonly index: Map<string, number>;
  private readonly numbers: Map<string, number>;
  private readonly narrower = new Map<number, Uint8Array>();
  private readonly lastClass: number;

  constructor(readonly graphs: GraphEntry[], readonly at: Columns, index: Map<string, number>) {
    this.index = index;
    this.lastClass = at.category.lastIndexOf(CLASS);
    this.numbers = new Map(graphs.map((graph, i) => [graph.id, i]));
    this.snapshot = snapshotOf(graphs);
  }

  find(id: string): number | undefined {
    return this.index.get(id);
  }

  kind(graph: number): Kind {
    return this.graphs[graph].kind;
  }

  graph(i: number, late: readonly string[] = []): Graph {
    const { id, origin, role, kind, version, sourceAt, releasedAt, staleAt, counts } = this.graphs[i];
    return {
      id, origin, role, kind, version, sourceAt, releasedAt, staleAt,
      stale: late.includes(id) || Date.parse(staleAt) <= Date.now(),
      facts: counts.facts + counts.values,
    };
  }

  item(i: number): Item {
    const { at } = this;
    const category = CATEGORIES[at.category[i]];
    const type = at.type[i];
    const code = at.codes.get(i);
    const description = at.descriptions.get(i);
    return {
      id: at.ids[i], label: at.labels[i], category,
      ...(type >= 0 ? { type: at.ids[type] } : {}),
      typeLabel: type >= 0 ? at.labels[type] : category === "entity" ? "No recorded class" : NAMES[category],
      ...(at.typeCalculated.has(i) ? { typeCalculated: true as const } : {}),
      ...(code === undefined ? {} : { code }),
      ...(description === undefined ? {} : { description }),
      graph: this.graphs[at.home[i]].id,
    };
  }

  notes(i: number): Note[] {
    return (this.at.notes.get(i) ?? []).map(({ graph, reason, text }) => ({ graph: this.graphs[graph].id, reason, text }));
  }

  /** The narrowest classes of a record. */
  classesOf(i: number): number[] {
    return this.at.type[i] < 0 ? [] : [this.at.type[i], ...this.at.moreTypes.get(i) ?? []];
  }

  /** Whether a record belongs to a class, with the classes marked by `within`. */
  isIn(marks: Uint8Array, i: number): boolean {
    return marks[this.at.type[i]] === 1 || !!this.at.moreTypes.get(i)?.some(type => marks[type]);
  }

  /** Graphs that declare an item, for filters. */
  declaredIn(i: number): number[] {
    return [this.at.home[i], ...this.at.alsoIn.get(i) ?? []];
  }

  neighbour(edge: number): number {
    return edge & 1 ? this.at.subject[edge >>> 1] : this.at.object[edge >>> 1];
  }

  /**
   * The run of edges that leave or enter an item along one relationship, as positions in
   * `edges`. They sit together, so finding them takes two binary searches however large the hub.
   */
  along(item: number, direction: Direction, predicate: number): [start: number, end: number] {
    const { at } = this;
    const wanted = (direction === "in" ? 1 : 0) * at.ids.length + at.rank[predicate];
    const place = (position: number) => {
      const edge = at.edges[position];
      return (edge & 1) * at.ids.length + at.rank[at.predicate[edge >>> 1]];
    };
    const search = (before: (key: number) => boolean) => {
      let low = at.firstEdge[item], high = at.firstEdge[item + 1];
      while (low < high) {
        const middle = (low + high) >>> 1;
        if (before(place(middle))) low = middle + 1;
        else high = middle;
      }
      return low;
    };
    return [search(key => key < wanted), search(key => key <= wanted)];
  }

  fact(position: number): Fact {
    const { at } = this;
    const [s, p, o] = [at.subject[position], at.predicate[position], at.object[position]];
    const { id: graph, kind } = this.graphs[at.source[position]];
    return {
      id: [graph, at.ids[s], at.ids[p], at.ids[o]].join("/"), graph, kind,
      subject: this.item(s), predicate: this.item(p), object: this.item(o),
    };
  }

  premise(place: number): Fact {
    if (place >= 0) return this.fact(place);
    // Whose value it is: the last item whose values start at or before it.
    const { firstValue } = this.at;
    let low = 0, high = firstValue.length - 1;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (firstValue[middle + 1] <= -1 - place) low = middle + 1;
      else high = middle;
    }
    return this.attribute(low, -1 - place);
  }

  /** The statement a reference names, if this reader can see it. */
  findFact(id: string): number | undefined {
    const [graphId, ...terms] = id.split("/");
    const graph = this.numbers.get(graphId);
    const [s, p, o] = terms.map(term => this.find(term));
    if (graph === undefined || s === undefined || p === undefined || o === undefined) return undefined;
    const [start, end] = this.along(s, "out", p);
    for (let i = start; i < end; i++) {
      const position = this.at.edges[i] >>> 1;
      if (this.at.object[position] === o && this.at.source[position] === graph) return position;
    }
    return undefined;
  }

  attribute(subject: number, position: number): Fact {
    const { at } = this;
    const { id: graph, kind } = this.graphs[at.valueSource[position]];
    const [value, datatype, language] = [at.values[position], at.datatypes[position], at.languages[position]];
    const object: Literal = { value, ...(datatype ? { datatype } : {}), ...(language ? { language } : {}) };
    const predicate = at.valuePredicate[position];
    const mark = "~" + digest([value, datatype, language].join("\n")).slice(0, 16);
    return {
      id: [graph, at.ids[subject], at.ids[predicate], mark].join("/"), graph, kind,
      subject: this.item(subject), predicate: this.item(predicate), object,
    };
  }

  /** The classes that a class is directly a kind of. */
  broaderThan(item: number): number[] {
    const predicate = this.find(SUBCLASS);
    if (predicate === undefined) return [];
    return Array.from(this.at.edges.subarray(...this.along(item, "out", predicate)), edge => this.neighbour(edge));
  }

  /**
   * Marks a class, every narrower one, and those that mean the same, so a filter for a class finds
   * all its records. Classes come first, so the marks end with them.
   */
  within(type: string): Uint8Array {
    const start = this.find(type);
    if (start === undefined || this.at.category[start] !== CLASS) return new Uint8Array(0);
    const known = this.narrower.get(start);
    if (known) return known;
    const { at } = this;
    const marks = new Uint8Array(this.lastClass + 1);
    marks[start] = 1;
    const ways = ([[SUBCLASS, "in"], [EQUIVALENT_CLASS, "in"], [EQUIVALENT_CLASS, "out"]] as const)
      .flatMap(([id, direction]) => this.find(id) === undefined ? [] : [{ predicate: this.find(id)!, direction }]);
    for (const queue = [start]; queue.length > 0;) {
      const item = queue.pop()!;
      for (const { predicate, direction } of ways) {
        const [from, to] = this.along(item, direction, predicate);
        for (let i = from; i < to; i++) {
          const narrower = this.neighbour(at.edges[i]);
          if (marks[narrower]) continue;
          marks[narrower] = 1;
          queue.push(narrower);
        }
      }
    }
    this.narrower.set(start, marks);
    return marks;
  }
}

const NAMES: Record<Category, string> = {
  entity: "Record", class: "Class", relationship: "Relationship", rule: "Rule",
};
