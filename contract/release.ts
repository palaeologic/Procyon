/**
 * Release format, version 1: what a publisher hands to Explorer.
 *
 *   <root>/active.json                which manifests are live, replaced atomically
 *   <root>/manifests/<sha256>.json    Manifest
 *   <root>/graphs/<sha256>.json       GraphFile, the projection Explorer reads
 *   <root>/rdf/<sha256>.nq            the same graph as RDF, with PROV-O proofs
 *
 * Every file but active.json is named by the SHA-256 of its bytes and never changes, so
 * a graph that didn't change keeps its file. Explorer reads `graphs` only. The RDF is the
 * authoritative copy: `python -m release verify` rebuilds the projection from it.
 */
import type { Category, Kind, Note, Role } from "./explorer.ts";

export interface Active {
  v: 1;
  current: string;
  /** Up to two earlier manifests, newest first. */
  previous: string[];
  /** Graphs whose latest update failed or is overdue, and the graphs that depend on them. */
  late: string[];
  /** Graphs nobody may read in any version, until the operator lifts it. Outranks every manifest. */
  quarantined: string[];
}

export interface Manifest {
  v: 1;
  /** The operator's name for this release. Readers never see it, since it would reveal hidden updates. */
  release: string;
  validation: "passed";
  /** SHA-256 of the SHACL shapes that were applied. */
  shapes: string;
  /** Namespace IRI to identifier prefix. Any other IRI becomes `x` plus a digest. */
  namespaces: Record<string, string>;
  graphs: GraphEntry[];
}

export interface GraphEntry {
  id: string;
  /** Name of the graph in the RDF file. */
  iri: string;
  origin: string;
  role: Role;
  kind: Kind;
  /** Groups graphs that are released together. It never grants anyone access. */
  audience: string;
  state: "released" | "quarantined" | "staged";
  version: string;
  mapping: string;
  /** Conclusions only. */
  reasoner?: string;
  /** Exact versions this graph was built from. Conclusions need one record graph and one ontology graph. */
  requires: { id: string; sha256: string }[];
  sourceAt: string;
  releasedAt: string;
  staleAt: string;
  counts: { items: number; facts: number; values: number; notes: number };
  sha256: string;
  rdf: string;
}

/** Numbers below are positions in `terms`, or in another graph's `facts` where stated. */
export interface GraphFile {
  v: 1;
  /** Every identifier this graph mentions. The first `labels.length` are declared here. */
  terms: string[];
  labels: string[];
  /** Class of each declared record, or -1. Empty for an ontology. */
  types: number[];
  /** Ontology only: what each declared term is, and its IRI. */
  categories?: Exclude<Category, "entity">[];
  iris?: string[];
  /** Keyed by position. */
  descriptions: Record<string, string>;
  codes: Record<string, string>;
  /** Subject, predicate and object of each statement between terms, three numbers per fact. */
  facts: number[];
  /** Subject, predicate, value, then datatype and language, either of which may be "". */
  values: [number, number, string, string, string][];
  notes: [number, Note["reason"], string][];
  /** Conclusions only, one per fact: rule, then positions of the record facts and ontology facts behind it. */
  proofs?: [rule: number, records: number[], ontology: number[]][];
}

/** What must never be loaded or shown, whatever a release says. */
export interface Policy {
  v: 1;
  prohibited: {
    /** Predicate IRIs. */
    predicates: string[];
    /** Regular expressions tested against every label, code, description, note and value. */
    patterns: string[];
  };
}

/** Terms every ontology graph declares when it uses them. */
export const TYPE = "rdf_type";
export const SUBCLASS = "rdfs_subClassOf";
export const SUBPROPERTY = "rdfs_subPropertyOf";
export const DOMAIN = "rdfs_domain";
export const RANGE = "rdfs_range";
export const CHAIN = "procyon_chainOf";
