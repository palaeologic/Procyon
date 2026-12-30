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

export interface Fixture { manifest: Manifest; files: Map<string, GraphFile> }

export function build(drafts: Draft[]): Fixture {
  const files = new Map<string, GraphFile>();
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
    const side = (role: Role) => requires.find(other => graphs.find(graph => graph.id === other)?.role === role)!;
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
          const place = (graph: string, triple: Triple) => positions.get(graph)!.get(triple.join(" "));
          const from = drafts.find(other => other.id === side("records"))!, facts = from.facts?.length ?? 0;
          const number = (triple: Triple) => {
            const value = from.values?.findIndex(value => value.slice(0, 3).join(" ") === triple.join(" ")) ?? -1;
            return place(from.id, triple) ?? (value >= 0 ? facts + value : facts + (from.values?.length ?? 0) + place(id, triple)!);
          };
          return [at.get(rule)!, records.map(number), ontology.map(triple => place(side("ontology"), triple)!), ...steps];
        }),
      } : {}),
    };
    const sha256 = digest(JSON.stringify(file));
    files.set(sha256, file);
    graphs.push({
      id, iri: "urn:procyon:graph:" + id, origin: "Origin of " + id, role, audience: id,
      kind: role === "conclusions" ? "Calculated" : "Original", state: "released", version: "1", mapping: "1.0",
      ...(role === "conclusions" ? { reasoner: "1.0" } : {}),
      requires: requires.map(other => ({ id: other, sha256: graphs.find(graph => graph.id === other)!.sha256 })),
      sourceAt: time, releasedAt: time, staleAt: "2999-01-01T00:00:00Z",
      counts: { items: items.length, facts: facts.length, values: values.length, notes: notes.length },
      sha256, rdf: "0".repeat(64), ...draft.entry,
    });
  }
  return { manifest: { v: 1, release: "test", validation: "passed", shapes: "0".repeat(64), namespaces: {}, graphs }, files };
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
  return { manifest: { ...next.manifest, graphs }, files: new Map([...live.files, ...next.files]) };
}

/** What an engine needs to compare versions. */
export function history({ manifest, files }: Fixture, granted: string[]) {
  return () => earlier(readable(manifest, granted)).map(({ graphs, compare }) => ({
    compare, scope: load(graphs.map((entry): Released => ({ entry, file: files.get(entry.sha256)! })), openPolicy),
  }));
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
