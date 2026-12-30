/** Explorer v1. All references are opaque, never capability tokens. */
export type Kind = "Original" | "Calculated";
export type Category = "entity" | "class" | "relationship" | "rule";
export type Direction = "in" | "out";
export interface Graph {
  id: string;
  origin: string;
  role: "records" | "ontology" | "conclusions";
  kind: Kind;
  version: string;
  releasedAt: string;
  sourceAt: string;
  staleAt: string;
  count: number;
}
export interface Item {
  id: string;
  label: string;
  category: Category;
  type: string; // class ID for records
  typeLabel: string;
  graph: string;
  kind: Kind;
  description?: string;
}
export interface Fact {
  id: string;
  graph: string;
  kind: Kind;
  subject: Item;
  predicate: Item;
  object: Item | string; // string values are literals
}
export interface Proof {
  rule: Item;
  premises: Fact[]; // including the ontology statement
  fingerprint: string;
  release: string;
  mapping: string;
  reasoner: string;
  ontology: string;
}
export interface Group {
  predicate: Item;
  direction: Direction;
  count: number;
}
export interface Page { limit?: number; cursor?: string }
export interface Filters { type?: string; origin?: string }
export interface Pattern extends Page {
  type: string;
  predicate: string;
  direction: Direction;
  min: number;
  targetType?: string;
}
export interface Inputs {
  path: { from: string; to: string; depth: number };
  pattern: Pattern;
  catalog: Page;
  search: Page & Filters & { text: string; category?: Category };
  describe: Page & { id: string };
  relationshipCounts: Page & Filters & { id: string };
  expand: Page & Filters & { id: string; predicate: string; direction: Direction };
  explain: { id: string };
  definitions: Page & { id: string };
}
export interface Outputs {
  path: { edges: Fact[] };
  pattern: { matches: { item: Item; count: number }[] };
  catalog: { entries: Graph[]; types: Item[] };
  search: { items: Item[] };
  describe: { item: Item; attributes: Fact[]; review: Fact[] };
  relationshipCounts: { groups: Group[] };
  expand: { edges: Fact[] };
  explain: { conclusion: Fact; proof: Proof };
  definitions: { item: Item; facts: Fact[] };
}
export type Op = keyof Inputs;
export type RequestV1<K extends Op = Op> = {
  [P in K]: { v: 1; op: P; input: Inputs[P]; snapshot?: string }
}[K];
export interface Status {
  v: 1;
  snapshot: string;
  graphs: Graph[];
  stale: boolean;
  complete: boolean;
  truncated: boolean;
  reason?: "page" | "budget" | "bytes" | "timeout" | "cancelled" | "expired" | "busy" | "unavailable" | "invalid" | "not-found";
  returned: number;
  total?: number;
  next?: string;
}
export type Reply<K extends Op> = Status & { data?: Outputs[K] };
