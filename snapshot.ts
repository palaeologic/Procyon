import type { Graph, Item } from "./contract.ts";

/** Trusted offline publisher's v1 projection, accompanied by named-graph RDF. */
export interface RecordFact {
  id: string;
  s: string;
  p: string;
  o?: string;
  value?: string;
  review?: boolean;
  proof?: { rule: string; premises: string[]; fingerprint: string };
}
export type RecordItem = Omit<Item, "graph" | "kind">;
export interface Partition extends Graph {
  state: "released" | "quarantined" | "staged";
  audience: string;
  requires: string[]; // whole-graph dependencies, no mixed grants
  items: RecordItem[];
  facts: RecordFact[];
  checksum: string;
}
export interface Bundle {
  v: 1;
  release: string;
  mapping: string;
  reasoner: string;
  ontology: string;
  validation: "passed";
  graphs: Partition[];
  rdfChecksum: string;
}
