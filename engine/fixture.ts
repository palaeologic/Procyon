/** Small releases for tests and benchmarks, written the way a publisher would write them. */
import type { Category, Note, Role } from "../contract/explorer.ts";
import type { GraphEntry, GraphFile, Manifest, Policy } from "../contract/release.ts";
import { digest } from "./digest.ts";
import { load, type Released } from "./load.ts";
import { earlier, readable } from "./readable.ts";

type Triple = [subject: string, predicate: string, object: string];
export interface Draft {
  id: string;
  role: Role;
  items?: Record<string, { label: string; type?: string; category?: Exclude<Category, "entity">; code?: string; description?: string; iri?: string }>;
  facts?: Triple[];
  values?: [subject: string, predicate: string, value: string, datatype?: string, language?: string][];
  notes?: [about: string, reason: Note["reason"], text: string][];
  /** Lines up with `facts`: a rule, statements about records, ontology facts, steps. */
  proofs?: [rule: string, records: Triple[], ontology: Triple[], steps?: number][];
  requires?: string[];
  entry?: Partial<GraphEntry>;
}

export const time = "2030-01-01T00:00:00Z";
export const openPolicy: Policy = { v: 1, prohibited: { predicates: [], patterns: [] } };

export interface Fixture { manifest: Manifest; files: Map<string, GraphFile>; rdf: Map<string, string> }

export const RECORDS = "https://example.org/id/", TERMS = "https://example.org/terms#";
const [RDF, RDFS, PROV, DCTERMS] = ["http://www.w3.org/1999/02/22-rdf-syntax-ns#", "http://www.w3.org/2000/01/rdf-schema#", "http://www.w3.org/ns/prov#", "http://purl.org/dc/terms/"];
const KINDS = { class: RDFS + "Class", relationship: RDF + "Property", rule: PROV + "Plan" };
/** Terms such as `rdf_type` stand for the real ones. */
const termIri = (name: string) => name.replace(/^rdf_/, RDF).replace(/^rdfs_/, RDFS).replace(/^(?!http)/, TERMS);

/** A graph as RDF, in the form that docs/release.md describes. `at` names a version of each graph, such as `a@1`, and `whose` the graph behind a premise. */
function rdf({ id, role, items = {}, facts = [], values = [], notes = [], proofs = [] }: Draft, iri: string, at: (id: string) => string, whose: (premise: Triple, role: Role) => string): string {
  const name = (item: string) => role === "ontology" || !/^[a-z]+\d*$/.test(item) ? termIri(item) : RECORDS + item;
  const lines = new Set<string>();
  const say = (s: string, p: string, o: string) => lines.add(`<${s}> <${p}> ${o} <${iri}> .\n`);
  const text = (value: string) => JSON.stringify(value);
  for (const [item, { label, type, category, code, description }] of Object.entries(items)) {
    say(name(item), RDFS + "label", text(label));
    if (type) say(name(item), RDF + "type", `<${termIri(type)}>`);
    if (code) say(name(item), DCTERMS + "identifier", text(code));
    if (description) say(name(item), DCTERMS + "description", text(description));
    if (category) say(name(item), RDF + "type", `<${KINDS[category]}>`);
  }
  for (const [s, p, o] of facts) say(name(s), termIri(p), `<${name(o)}>`);
  for (const [s, p, value, datatype, language] of values) {
    say(name(s), termIri(p), text(value) + (language ? "@" + language : datatype ? `^^<http://www.w3.org/2001/XMLSchema#${datatype}>` : ""));
  }
  for (const [about, reason, words] of notes) {
    const note = "urn:procyon:note:" + digest([about, reason, words].join("\n"));
    say(note, DCTERMS + "subject", `<${name(about)}>`);
    say(note, RDFS + "comment", text(words));
  }
  proofs.forEach(([rule, records, ontology], i) => {
    const [s, p, o] = facts[i], statement = `urn:procyon:statement:${at(id)}:${facts[i].join(":")}`, proof = "urn:procyon:proof:" + digest(statement);
    say(statement, RDF + "subject", `<${name(s)}>`);
    say(statement, RDF + "predicate", `<${termIri(p)}>`);
    say(statement, RDF + "object", `<${name(o)}>`);
    say(statement, PROV + "wasGeneratedBy", `<${proof}>`);
    say(proof, PROV + "qualifiedAssociation", `<urn:procyon:association:${rule}>`);
    say("urn:procyon:association:" + rule, PROV + "hadPlan", `<${termIri(rule)}>`);
    for (const [triples, role] of [[records, "records"], [ontology, "ontology"]] as const) {
      for (const triple of triples) say(proof, PROV + "used", `<urn:procyon:statement:${at(whose(triple, role))}:${triple.join(":")}>`);
    }
  });
  return [...lines].sort().join("");
}

export function build(drafts: Draft[]): Fixture {
  const files = new Map<string, GraphFile>(), released = new Map<string, string>();
  const graphs: GraphEntry[] = [];
  const positions = new Map<string, Map<string, number>>();
  for (const draft of drafts) {
    const { id, role, facts = [], values = [], notes = [], requires = [] } = draft;
    const items = Object.entries(draft.items ?? {}).sort(([a], [b]) => a < b ? -1 : 1);
    const own = items.map(([name]) => name);
    const mentioned = new Set([...items.flatMap(([, item]) => item.type ?? []), ...facts.flat(),
      ...values.flatMap(([s, p]) => [s, p]), ...draft.proofs?.map(([rule]) => rule) ?? []]);
    const terms = [...own, ...[...mentioned].filter(name => !own.includes(name)).sort()];
    const at = new Map(terms.map((term, i) => [term, i]));
    const rows = facts.map((fact, i) => ({ fact, place: fact.map(term => at.get(term)!), proof: draft.proofs?.[i] }))
      .sort((a, b) => a.place[0] - b.place[0] || a.place[1] - b.place[1] || a.place[2] - b.place[2]);
    positions.set(id, new Map(rows.map(({ fact }, i) => [fact.join(" "), i])));
    const sides = (role: Role) => requires.flatMap(other => drafts.find(one => one.id === other && one.role === role) ?? []);
    /** The number of a statement about records, and the graph that says it: the first of those that do, or this one. */
    const locate = (triple: Triple): [number: number, graph: string] => {
      let first = 0;
      for (const { id: source, facts = [], values = [] } of sides("records")) {
        const fact = positions.get(source)!.get(triple.join(" ")), value = values.findIndex(value => value.slice(0, 3).join(" ") === triple.join(" "));
        if (fact !== undefined || value >= 0) return [first + (fact ?? facts.length + value), source];
        first += facts.length + values.length;
      }
      return [first + positions.get(id)!.get(triple.join(" "))!, id];
    };
    const pick = (key: "code" | "description") => Object.fromEntries(items.flatMap(([, item], i) => item[key] ? [[i, item[key]]] : []));
    const file: GraphFile = {
      v: 1, terms, labels: items.map(([, item]) => item.label),
      types: role === "records" ? items.map(([, { type }]) => type === undefined ? -1 : at.get(type)!) : [],
      ...(role === "ontology" ? {
        categories: items.map(([, item]) => item.category!), iris: items.map(([name, { iri }]) => iri ?? "https://example.org/terms#" + name),
      } : {}),
      codes: pick("code"), descriptions: pick("description"),
      facts: rows.flatMap(row => row.place),
      values: values.map(([s, p, value, datatype = "", language = ""]) => [at.get(s)!, at.get(p)!, value, datatype, language]),
      notes: notes.map(([about, reason, text]) => [at.get(about)!, reason, text]),
      ...(role === "conclusions" ? {
        proofs: rows.map(({ proof }) => {
          const [rule, records, ontology, ...steps] = proof!;
          const [terms] = sides("ontology");
          return [at.get(rule)!, records.map(triple => locate(triple)[0]), ontology.map(triple => positions.get(terms.id)!.get(triple.join(" "))!), ...steps];
        }),
      } : {}),
    };
    const sha256 = digest(JSON.stringify(file));
    files.set(sha256, file);
    const version = (other: string) => graphs.find(graph => graph.id === other)?.version ?? draft.entry?.version ?? "1";
    const iri = `urn:procyon:graph:${id}:${version(id)}`;
    const quads = rdf(draft, iri, other => `${other}@${version(other)}`, (premise, role) => role === "ontology" ? sides(role)[0].id : locate(premise)[1]);
    released.set(digest(quads), quads);
    graphs.push({
      id, iri, origin: "Origin of " + id, role, audience: id,
      kind: role === "conclusions" ? "Calculated" : "Original", state: "released", version: "1", mapping: "1.0",
      ...(role === "conclusions" ? { reasoner: "1.0" } : {}),
      requires: requires.map(other => ({ id: other, sha256: graphs.find(graph => graph.id === other)!.sha256 })),
      sourceAt: time, releasedAt: time, staleAt: "2999-01-01T00:00:00Z",
      counts: { items: items.length, facts: facts.length, values: values.length, notes: notes.length },
      sha256, rdf: digest(quads), ...draft.entry,
    });
  }
  return { manifest: { v: 1, release: "test", validation: "passed", shapes: "0".repeat(64), namespaces: { [RECORDS]: "", [TERMS]: "" }, graphs }, files, rdf: released };
}

export function open({ manifest, files }: Fixture, granted: string[], policy = openPolicy) {
  return load(readable(manifest, granted).map((entry): Released => ({ entry, file: files.get(entry.sha256)! })), policy);
}

/** Publishes `next` over `live`: a graph that changed, or whose evidence did, remembers what it replaced. */
export function publish(live: Fixture, next: Fixture): Fixture {
  const graphs = next.manifest.graphs.map(entry => {
    const known = live.manifest.graphs.find(({ id }) => id === entry.id);
    if (!known) return entry;
    const { before, ...old } = known;
    const same = known.sha256 === entry.sha256 &&
      (entry.role === "records" || JSON.stringify(known.requires) === JSON.stringify(entry.requires));
    return { ...entry, before: same ? before : old };
  });
  return { manifest: { ...next.manifest, graphs }, files: new Map([...live.files, ...next.files]), rdf: new Map([...live.rdf, ...next.rdf]) };
}

/** What an engine needs to compare versions. */
export function history({ manifest, files }: Fixture, granted: string[]) {
  return () => earlier(readable(manifest, granted)).map(({ graphs, compare }) => ({
    compare, scope: load(graphs.map((entry): Released => ({ entry, file: files.get(entry.sha256)! })), openPolicy),
  }));
}

/** A laboratory and an ontology of cells, for the same readers. A rule finds that a marker of one is a molecule of the other. */
export function severalSources(change: (drafts: Draft[]) => void = () => {}): Fixture {
  const kind = (label: string) => ({ label, category: "class" as const }), link = (label: string) => ({ label, category: "relationship" as const });
  const same: Triple = ["m1", "owl_sameAs", "p1"];
  const drafts: Draft[] = [
    {
      id: "terms", role: "ontology",
      items: {
        Marker: kind("Marker"), Molecule: kind("Molecule"), Cell: kind("Cell"), Sample: kind("Sample"), rdf_type: link("Type"), owl_sameAs: link("Same as"),
        gene: link("Gene"), expresses: link("Expresses"), holds: link("Holds"), rule_gene: { label: "The same gene", category: "rule" }, rule_marker: { label: "Cells with a marker", category: "rule" },
      },
      facts: [["rule_gene", "holds", "owl_sameAs"]],
    },
    {
      id: "cells", role: "records", requires: ["terms"], entry: { audience: "lab", version: "2.0" },
      items: {
        c1: { label: "T cell", type: "Cell", description: "From the ontology." }, p1: { label: "CD3", type: "Molecule" }, both: { label: "B cell", type: "Cell" },
      },
      facts: [["c1", "rdf_type", "Cell"], ["p1", "rdf_type", "Molecule"], ["c1", "expresses", "p1"], ["both", "rdf_type", "Cell"], ["both", "expresses", "p1"]],
      values: [["p1", "gene", "G1"]],
    },
    {
      id: "lab", role: "records", requires: ["terms"], entry: { audience: "lab", version: "7" },
      items: {
        m1: { label: "Marker 1", type: "Marker" }, s1: { label: "Sample 1", type: "Sample" },
        // The first only has a name here, so that the link can lead there. The second is described by both.
        c1: { label: "T cell" }, both: { label: "B lymphocyte", type: "Cell", code: "B-1" },
      },
      facts: [["m1", "rdf_type", "Marker"], ["s1", "rdf_type", "Sample"], ["s1", "holds", "c1"], ["both", "rdf_type", "Cell"], ["s1", "holds", "both"]],
      values: [["m1", "gene", "G1"], ["both", "gene", "G2"]],
    },
    {
      id: "joint", role: "conclusions", requires: ["cells", "lab", "terms"], entry: { audience: "lab", version: "2.0+7+1" },
      facts: [same, ["c1", "expresses", "m1"]], notes: [["m1", "contradiction", "Only both sources together show this."]],
      proofs: [["rule_gene", [["m1", "gene", "G1"], ["p1", "gene", "G1"]], []], ["rule_marker", [same, ["c1", "expresses", "p1"]], [], 2]],
    },
  ];
  change(drafts);
  return build(drafts);
}

/** Two record sets with different audiences, sharing one ontology. Set B adds one receptor to the same target. */
export function twoAudiences(change: (drafts: Draft[]) => void = () => {}): Fixture {
  const relation = (label: string) => ({ label, category: "relationship" as const });
  const drafts: Draft[] = [
    {
      id: "terms", role: "ontology",
      items: {
        Record: { label: "Record", category: "class" }, Target: { label: "Target", category: "class" },
        Receptor: { label: "Receptor", category: "class", description: "A receptor record." },
        rdf_type: relation("Type"), rdfs_subClassOf: relation("Kind of"), rdfs_subPropertyOf: relation("Kind of"),
        rdfs_domain: relation("Starts from"), rdfs_range: relation("Leads to"),
        recorded: relation("Recorded link"), associated: relation("Association"), near: relation("Next to"),
        status: relation("Status"), recordedOn: relation("Recorded on"), size: relation("Size"),
        rule_subproperty: { label: "Broader relationship", category: "rule" },
      },
      facts: [
        ["Target", "rdfs_subClassOf", "Record"], ["Receptor", "rdfs_subClassOf", "Record"],
        ["recorded", "rdfs_subPropertyOf", "associated"], ["recorded", "rdfs_domain", "Target"], ["recorded", "rdfs_range", "Receptor"],
      ],
    },
    {
      id: "a", role: "records", requires: ["terms"], entry: { audience: "standard" },
      items: {
        t1: { label: "Target 1", type: "Target", code: "T-001" }, t2: { label: "Target 2", type: "Target" },
        r1: { label: "Receptor 1", type: "Receptor" }, r2: { label: "Receptor 2", type: "Receptor" },
        r10: { label: "Receptor 10", type: "Receptor" }, plain: { label: "Émile–Unclassified" },
      },
      facts: [
        ["t1", "rdf_type", "Target"], ["t2", "rdf_type", "Target"],
        ["t1", "recorded", "r1"], ["t1", "recorded", "r2"], ["t1", "recorded", "r10"], ["t2", "recorded", "r2"], ["r10", "near", "plain"],
      ],
      values: [["t1", "status", "Recorded"], ["t1", "recordedOn", "2026-12-30", "date"], ["t2", "status", "Archived"], ["t1", "size", "12", "integer"]],
      notes: [["t2", "missing", "No allele is recorded for this target."]],
    },
    {
      id: "a-calculated", role: "conclusions", requires: ["a", "terms"], entry: { audience: "standard" },
      facts: [["t1", "associated", "r1"], ["t1", "associated", "r2"]],
      proofs: ["r1", "r2"].map(r => ["rule_subproperty", [["t1", "recorded", r]], [["recorded", "rdfs_subPropertyOf", "associated"]]]),
    },
    {
      id: "b", role: "records", requires: ["terms"], entry: { audience: "extended" },
      items: { t1: { label: "Target 1", type: "Target" }, secret: { label: "Receptor 99", type: "Receptor" }, r2: { label: "Receptor 2", type: "Receptor" } },
      facts: [["t1", "recorded", "secret"], ["t1", "recorded", "r2"]],
      values: [["t1", "status", "Hidden status"]],
    },
    {
      id: "b-calculated", role: "conclusions", requires: ["b", "terms"], entry: { audience: "extended" },
      facts: [["t1", "associated", "secret"]],
      proofs: [["rule_subproperty", [["t1", "recorded", "secret"]], [["recorded", "rdfs_subPropertyOf", "associated"]]]],
    },
  ];
  change(drafts);
  return build(drafts);
}
export const STANDARD = ["terms", "a", "a-calculated"];
export const EXTENDED = [...STANDARD, "b", "b-calculated"];
