/** A release of any size, shaped like the demo: hubs, shared neighbours, classes, attributes and conclusions. */
import type { GraphEntry, GraphFile } from "../contract/release.ts";
import { digest } from "../engine/digest.ts";
import type { Released } from "../engine/load.ts";
import { time } from "../engine/fixture.ts";

const CLASSES = ["Allele", "Peptide", "Receptor", "Target"];
const LINKS = ["includes", "near", "recorded"];
type Value = GraphFile["values"][number];
export const HUB = "e0000003";

/** The same numbers every time, so two runs measure the same work. */
export function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

function released(entry: Pick<GraphEntry, "id" | "role"> & Partial<GraphEntry>, file: GraphFile): Released {
  return {
    file,
    entry: {
      iri: "urn:bench:" + entry.id, origin: entry.id, audience: "bench", state: "released", version: "1", mapping: "1",
      kind: entry.role === "conclusions" ? "Calculated" : "Original", requires: [],
      sourceAt: time, releasedAt: time, staleAt: "2999-01-01T00:00:00Z",
      counts: { items: file.labels.length, facts: file.facts.length / 3, values: file.values.length, notes: 0 },
      sha256: digest(entry.id + file.facts.length), rdf: "", ...entry,
    },
  };
}

/** `measured` gives every record a number and a date too, and every fourth one a place. */
export function synthetic(records: number, links: number, hub = 5000, measured = false): Released[] {
  const next = random(42);
  const attributes = ["status", ...measured ? ["latitude", "longitude", "recordedOn", "size"] : []];
  const vocabulary = [...CLASSES, "associated", ...LINKS, "rdf_type", "rdfs_subPropertyOf", "rule_subproperty", ...attributes].sort();
  const term = (name: string) => vocabulary.indexOf(name);
  const terms = released({ id: "terms", role: "ontology" }, {
    v: 1, terms: vocabulary, labels: vocabulary, types: [],
    categories: vocabulary.map(name => CLASSES.includes(name) ? "class" : name.startsWith("rule") ? "rule" : "relationship"),
    iris: vocabulary.map(name => "https://example.org/terms#" + name), descriptions: {}, codes: {},
    facts: [term("recorded"), term("rdfs_subPropertyOf"), term("associated")], values: [], notes: [],
  });

  const ids = Array.from({ length: records }, (_, i) => "e" + String(i).padStart(7, "0"));
  const used = [...CLASSES, ...LINKS, "rdf_type", ...attributes].sort();
  const shift = (name: string) => records + used.indexOf(name);
  const found = new Set<number>();
  const size = records + 20;
  const add = (s: number, p: number, o: number) => found.add((s * 20 + (p - records)) * size + o);
  for (let i = 0; i < records; i++) add(i, shift("rdf_type"), shift(CLASSES[i % 4]));
  // Ten hubs with thousands of neighbours each, then links spread over everything.
  for (let h = 0; h < 10; h++) for (let i = 0; i < hub; i++) add(3 + h * 4, shift("recorded"), 2 + 4 * Math.floor(next() * records / 4));
  while (found.size < records + links) {
    const s = Math.floor(next() * records);
    add(s, shift(s % 4 === 3 ? "recorded" : LINKS[Math.floor(next() * 2)]), Math.floor(next() * records));
  }
  const facts: number[] = [];
  for (const code of Float64Array.from(found).sort()) {
    const left = Math.floor(code / size);
    facts.push(Math.floor(left / 20), records + left % 20, code % size);
  }
  const a = released({ id: "a", role: "records", requires: [{ id: "terms", sha256: terms.entry.sha256 }] }, {
    v: 1, terms: [...ids, ...used],
    labels: ids.map((_, i) => `${CLASSES[i % 4]} ${String(i).padStart(7, "0")}`), types: ids.map((_, i) => shift(CLASSES[i % 4])),
    descriptions: {}, codes: {}, facts,
    values: ids.flatMap((_, i): GraphFile["values"] => [
      [i, shift("status"), ["Recorded", "Archived", "Draft"][i % 3], "", ""],
      ...measured ? [
        [i, shift("size"), (next() * 100).toFixed(2), "decimal", ""] as Value, [i, shift("recordedOn"), new Date(Date.UTC(2016, 0, 1 + i % 3650)).toISOString().slice(0, 10), "date", ""] as Value,
        ...i % 4 ? [] : [[i, shift("latitude"), (next() * 180 - 90).toFixed(4), "decimal", ""] as Value, [i, shift("longitude"), (next() * 360 - 180).toFixed(4), "decimal", ""] as Value],
      ] : [],
    ]), notes: [],
  });

  const calculated: number[] = [], proofs: GraphFile["proofs"] = [];
  const mentioned = new Set<number>();
  for (let i = 0; i < facts.length; i += 3) if (facts[i + 1] === shift("recorded")) mentioned.add(facts[i]).add(facts[i + 2]);
  const own = [...mentioned].sort((x, y) => x - y);
  const at = new Map(own.map((record, i) => [record, i]));
  // "associated" sorts before every record identifier, and "rule_subproperty" after.
  const rows = own.length;
  for (let i = 0; i < facts.length; i += 3) {
    if (facts[i + 1] !== shift("recorded")) continue;
    calculated.push(at.get(facts[i])! + 1, 0, at.get(facts[i + 2])! + 1);
    proofs.push([rows + 1, [i / 3], [0]]);
  }
  const conclusions = released({
    id: "ac", role: "conclusions", reasoner: "1",
    requires: [{ id: "a", sha256: a.entry.sha256 }, { id: "terms", sha256: terms.entry.sha256 }],
  }, {
    v: 1, terms: ["associated", ...own.map(record => ids[record]), "rule_subproperty"], labels: [], types: [],
    descriptions: {}, codes: {}, facts: calculated, values: [], notes: [], proofs,
  });
  return [terms, a, conclusions];
}

/** Records that have nothing but links, given as pairs of numbers. */
export function linked(records: number, pairs: Iterable<[number, number]>): Released[] {
  const terms = released({ id: "terms", role: "ontology" }, {
    v: 1, terms: ["link"], labels: ["Link"], types: [], categories: ["relationship"], iris: ["https://example.org/terms#link"], descriptions: {}, codes: {}, facts: [], values: [], notes: [],
  });
  const ids = Array.from({ length: records }, (_, i) => "e" + String(i).padStart(7, "0"));
  const codes = new Set<number>();
  for (const [from, to] of pairs) codes.add(from * records + to);
  const a = released({ id: "a", role: "records", requires: [{ id: "terms", sha256: terms.entry.sha256 }] }, {
    v: 1, terms: [...ids, "link"], labels: ids, types: ids.map(() => -1), descriptions: {}, codes: {}, values: [], notes: [],
    facts: Array.from(Float64Array.from(codes).sort()).flatMap(code => [Math.floor(code / records), records, code % records]),
  });
  return [terms, a];
}
