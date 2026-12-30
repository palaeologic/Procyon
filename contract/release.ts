/**
 * Release format, version 1: what a publisher hands to Explorer.
 *
 *   <root>/active.json                which manifests are live, replaced atomically
 *   <root>/manifests/<sha256>.json    Manifest
 *   <root>/graphs/<sha256>.json       GraphFile, the projection Explorer reads
 *   <root>/rdf/<sha256>.nq            the same graph as RDF, with PROV-O proofs
 *
 * Every file but active.json is named by the SHA-256 of its bytes and never changes, so
 * a graph that didn't change keeps its file. Explorer reads `graphs`, and `rdf` only when someone
 * asks in SPARQL. The RDF is the authoritative copy: `python -m release verify` rebuilds the
 * projection from it.
 */
import type { Category, Kind, Note, Role } from "./explorer.ts";

export interface Active {
  v: 1;
  current: string;
  /** Up to two earlier manifests, newest first, for rollback. Explorer doesn't read them. */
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
  /**
   * Exact versions this graph was checked against. An ontology needs nothing, records need
   * their ontology, and conclusions need one or more record graphs of their own audience and then
   * the ontology of all these. Nobody can read a graph without also being allowed to read
   * everything it needs.
   */
  requires: { id: string; sha256: string }[];
  sourceAt: string;
  releasedAt: string;
  staleAt: string;
  counts: { items: number; facts: number; values: number; notes: number };
  sha256: string;
  rdf: string;
  /**
   * The version this one replaced, for "what changed". It belongs to the graph and not to the
   * release: if it depended on when some other graph was released, a reader could tell that a
   * hidden one had been.
   */
  before?: Omit<GraphEntry, "before">;
}

/** Numbers below are positions in `terms`, or the number of a fact in another graph where stated. */
export interface GraphFile {
  v: 1;
  /**
   * Every identifier this graph mentions. The first `labels.length` are declared here, in
   * identifier order. The rest follow in identifier order, and are declared by a graph it needs.
   */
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
  /** Subject, predicate and object of each statement between terms: three numbers per fact, in ascending order. */
  facts: number[];
  /** Subject, predicate, value, then datatype and language, either of which may be "". */
  values: [number, number, string, string, string][];
  notes: [number, Note["reason"], string][];
  /**
   * Conclusions only, one per fact: rule, then the numbers of the statements about records and of
   * the ontology facts behind it, both in reading order. Statements about records are numbered
   * through: for each record graph, in the order of `requires`, its facts and then its values,
   * and at the end the facts of this graph, which have proofs of their own. `steps` is the size of
   * the whole explanation: one, and the steps of every premise that is a conclusion itself. It is
   * left out when it is 1.
   */
  proofs?: [rule: number, records: number[], ontology: number[], steps?: number][];
}

/** The most steps that one explanation may have. */
export const MOST_STEPS = 100;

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
export const EQUIVALENT_CLASS = "owl_equivalentClass";
/** What else an ontology can say about its own terms and rules. */
export const ABOUT_TERMS = [
  "procyon_concludes", EQUIVALENT_CLASS, "owl_equivalentProperty", "owl_inverseOf", "owl_disjointWith",
  "owl_propertyDisjointWith", "owl_SymmetricProperty", "owl_TransitiveProperty", "owl_FunctionalProperty",
  "owl_InverseFunctionalProperty", "owl_AsymmetricProperty", "owl_IrreflexiveProperty",
];
/** Another name of a record. It is an attribute that search looks at too. */
export const OTHER_NAME = "skos_altLabel";
