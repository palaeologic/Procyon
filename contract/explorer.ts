/**
 * Exploration API, version 1: everything the browser and the server say to each other.
 *
 * Identifiers are opaque references and grant nothing. The server looks each one up
 * among the graphs this reader may see, so a hidden item and an invented one always
 * give the same answer.
 */

export const LIMITS = {
  /** Neighbours or rows in one page: the default, and the most a request may ask for. */
  page: 25,
  maxPage: 500,
  /** Records on one graph, and relationships opened on it. A saved view holds no more than that. */
  graph: 2000,
  steps: 200,
  /** Links in a path between two records, and shortest paths returned for one pair. */
  hops: 4,
  paths: 5,
  /** Conditions in one question, and how deeply they may nest. */
  conditions: 8,
  nesting: 3,
  /** Characters in a search or a compared value. */
  text: 96,
  /** Bytes in one reply, evidence included. */
  bytes: 2 * 1024 * 1024,
} as const;

export type Kind = "Original" | "Calculated";
export type Role = "ontology" | "records" | "conclusions";
export type Category = "entity" | "class" | "relationship" | "rule";
export type Direction = "in" | "out";

/** One released graph this reader may see. */
export interface Graph {
  id: string;
  /** Where its statements come from, in words. */
  origin: string;
  role: Role;
  kind: Kind;
  version: string;
  /** When the source was read, when this version was released, and when it goes stale. */
  sourceAt: string;
  releasedAt: string;
  staleAt: string;
  /** Past its deadline, or its latest update failed and this is the last good version. */
  stale: boolean;
  /** Absent for a live source, where nobody counts them. */
  facts?: number;
  /**
   * Read from a database for every question, and neither checked nor released. It has no version,
   * was read at the time of the answer, and is never released or stale, so those are empty.
   */
  live?: true;
  /** A live source that didn't answer this time. Everything else in the answer is without it. */
  missing?: true;
}

export interface Item {
  id: string;
  label: string;
  category: Category;
  /** Class of a record. Absent when the source gives none and none could be calculated. */
  type?: string;
  /** Readable class name, or the category of a definition. */
  typeLabel: string;
  /** Set when the class was worked out by a rule instead of recorded. */
  typeCalculated?: true;
  /** Published short reference, such as a catalogue number. */
  code?: string;
  description?: string;
  /** The graph that declares this item. */
  graph: string;
}

export interface Literal {
  value: string;
  /** Local name of the XSD datatype when it isn't plain text, such as `date`. */
  datatype?: string;
  language?: string;
}

export interface Fact {
  /** The same statement in the same graph keeps its reference across versions. */
  id: string;
  graph: string;
  kind: Kind;
  subject: Item;
  predicate: Item;
  object: Item | Literal;
}

/** Context to read before relying on a record. Never an error in the data. */
export interface Note {
  graph: string;
  reason: "missing" | "repeated" | "uncertain" | "limit" | "contradiction" | "other";
  text: string;
}

export interface Proof {
  rule: Item;
  /**
   * Facts in reading order: links, classes and attributes of records first, then the definitions
   * that connect them. A calculated one has an explanation of its own.
   */
  premises: Fact[];
  reasoner: string;
  mapping: string;
  /** SHA-256 of the explanation. The same inputs always give the same value. */
  fingerprint: string;
}

/** In place of a number that a live source could not count in time. It is never a real number of anything. */
export const UNCOUNTED = Number.MAX_SAFE_INTEGER;
export interface Count { item: Item; count: number }

/** Distinct neighbours along one relationship, counted only over graphs the reader may see. */
export interface Group {
  predicate: Item;
  direction: Direction;
  count: number;
  /** Whether these links are recorded, calculated, or some of each. */
  kinds: Kind[];
  /** The class of all these neighbours, when they share one and that is known. */
  type?: Item;
}

export interface ClassTerm { item: Item; broader: string[]; records: number }
export interface RelationshipTerm {
  item: Item;
  broader: string[];
  /** Classes its links start from and lead to. Empty when the ontology doesn't say. */
  from: string[];
  to: string[];
  links: number;
  /** Its objects are values, such as a date, instead of records. */
  literal: boolean;
}

export interface Change { change: "Added" | "Removed"; fact: Fact }

export interface Page { limit?: number; cursor?: string }
export interface Filters {
  /** Class of the item or neighbour, including its narrower classes. */
  type?: string;
  origin?: string;
  kind?: Kind;
}

/** A question is a class plus conditions on its records. Conditions on neighbours can nest. */
export type Condition = LinkCondition | ValueCondition;
export interface LinkCondition {
  predicate: string;
  direction: Direction;
  type?: string;
  /** One particular neighbour. */
  item?: string;
  /** At least this many distinct neighbours (1 if left out), or none at all. */
  count?: number | "none";
  where?: Condition[];
}
export interface ValueCondition {
  predicate: string;
  test: "present" | "absent" | "is" | "contains" | "from" | "to";
  value?: string;
}

export interface Inputs {
  catalog: Page;
  schema: Record<never, never>;
  search: Page & Omit<Filters, "kind"> & { text: string; category?: Category };
  describe: Page & { id: string };
  relationshipCounts: Page & Filters & { id: string };
  expand: Page & Filters & { id: string; predicate: string; direction: Direction };
  explain: { id: string };
  definitions: Page & { id: string };
  path: { from: string; to: string; hops: number; kind?: Kind };
  pattern: Page & { type: string; where: Condition[] };
  changes: Page & { id?: string };
}

export interface Outputs {
  /** `contents` counts records by class, or calculated links by relationship. */
  catalog: { entries: { graph: Graph; contents: Count[] }[]; types: Count[] };
  /** Rules aren't in it, since there can be thousands. `search` lists them, page by page. */
  schema: { classes: ClassTerm[]; relationships: RelationshipTerm[] };
  /**
   * `types` counts every match by class, before the class filter is applied. `also` says, by
   * identifier, under which other name an item was found whose own name doesn't match.
   */
  search: { items: Item[]; types: Count[]; also?: Record<string, string> };
  describe: { item: Item; types: Fact[]; notes: Note[]; attributes: Fact[] };
  relationshipCounts: { item: Item; groups: Group[] };
  expand: { edges: Fact[] };
  explain: { conclusion: Fact; proof: Proof };
  /** Notes come with every page. */
  definitions: { item: Item; facts: Fact[]; notes: Note[] };
  /** Shortest paths only. Each step is one fact, in its recorded direction. */
  path: { paths: Fact[][] };
  /** `counts` lines up with the link conditions of the question, in order. */
  pattern: { matches: { item: Item; counts: number[] }[] };
  /** `before` lists the earlier versions compared. Empty when there is nothing to compare. */
  changes: { before: Graph[]; changes: Change[] };
}

export type Op = keyof Inputs;
export type Request<K extends Op = Op> = {
  [P in K]: {
    v: 1;
    op: P;
    input: Inputs[P];
    /** Refuse to answer from any other data version. */
    snapshot?: string;
  }
}[K];

/**
 * Why a reply is not the whole answer.
 * `page` and `bytes` come with data and a way to continue. The others come without data, except
 * that `unavailable` comes with the rest when only some live sources are missing. `unsupported`
 * is a question that released data can answer and a live source can't.
 */
export type Reason =
  | "page" | "bytes"
  | "budget" | "timeout" | "cancelled" | "busy" | "starting" | "unavailable"
  | "expired" | "invalid" | "not-found" | "unsupported";

export interface Status {
  v: 1;
  /** Names the exact graph versions behind this answer. Hidden graphs never affect it. */
  snapshot: string;
  graphs: Graph[];
  stale: boolean;
  complete: boolean;
  truncated: boolean;
  reason?: Reason;
  returned: number;
  /** Everything that matches, when it could be counted. Never a partial count. */
  total?: number;
  next?: string;
}
export type Reply<K extends Op = Op> = Status & { data?: Outputs[K] };
