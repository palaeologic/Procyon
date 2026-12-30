import { describe, expect, test } from "bun:test";
import type { Reply } from "../contract/explorer.ts";
import type { GraphEntry, GraphFile, Policy } from "../contract/release.ts";
import { Engine } from "./index.ts";
import { build, EXTENDED, open, openPolicy, STANDARD, twoAudiences, type Draft, type Fixture } from "./fixture.ts";
import { readable } from "./readable.ts";

const HIDDEN = ["secret", "Receptor 99", "Hidden status", "Origin of b", "extended"];

const recorded = { by: "record", along: [{ predicate: "recorded", direction: "out" }] };
/** One request per operation, written with a placeholder where an identifier goes. */
const requests = (id: string) => [
  { op: "catalog", input: {} }, { op: "schema", input: {} }, { op: "search", input: { text: "" } },
  { op: "search", input: { text: id } }, { op: "search", input: { text: "", type: id } }, { op: "search", input: { text: "", origin: id } },
  { op: "describe", input: { id } }, { op: "relationshipCounts", input: { id } }, { op: "definitions", input: { id } },
  { op: "expand", input: { id, predicate: "recorded", direction: "in" } },
  { op: "expand", input: { id: "t1", predicate: id, direction: "out" } },
  { op: "expand", input: { id: "t1", predicate: "recorded", direction: "out", type: id } },
  { op: "explain", input: { id: `b-calculated/t1/associated/${id}` } },
  { op: "path", input: { from: "t1", to: id, hops: 20 } }, { op: "path", input: { from: id, to: "r1", hops: 1 } },
  { op: "pattern", input: { type: "Target", where: [{ predicate: "recorded", direction: "out", item: id }] } },
  { op: "changes", input: { id } },
  { op: "totals", input: { type: "Target", where: [], of: "size", by: [recorded] } }, { op: "totals", input: { type: id, where: [], by: [] } },
  { op: "totals", input: { type: "Target", where: [], of: id, by: [{ by: "class", along: [{ predicate: id, direction: "in" }] }] } },
  { op: "pattern", input: { type: "Target", where: [], within: { by: [recorded], key: [{ item: id }], of: "status" } } },
  { op: "places", input: { ids: ["t1", id] } }, { op: "places", input: { type: id, where: [] } }, { op: "pattern", input: { type: "Target", where: [], at: { latitude: 1, longitude: 2 } } },
].map(request => ({ v: 1, ...request }));

const reader = (fixture: Fixture, granted = STANDARD) => new Engine(open(fixture, granted), "secret of this process");

describe("a reader without access", () => {
  test("gets the same answer for a hidden item as for one that was never there", () => {
    const engine = reader(twoAudiences());
    const invented = requests("ghost1");
    requests("secret").forEach((request, i) => expect(engine.answer(request)).toEqual(engine.answer(invented[i])));
  });

  test("sees nothing change when only hidden graphs change", () => {
    const changed = twoAudiences(drafts => {
      Object.assign(drafts[3].items!, { extra: { label: "Another hidden one", type: "Receptor" } });
      drafts[3].items!.t1.label = "A different hidden label";
      drafts[3].facts!.push(["t1", "recorded", "extra"]);
      drafts[3].entry = { ...drafts[3].entry, version: "2", releasedAt: "2031-01-01T00:00:00Z", staleAt: "2020-01-01T00:00:00Z" };
    });
    const [before, after] = [reader(twoAudiences()), reader(changed)];
    for (const id of ["t1", "secret", "extra"]) {
      for (const request of requests(id)) {
        expect(JSON.stringify(after.answer(request))).toBe(JSON.stringify(before.answer(request)));
      }
    }
    // The other reader proves that the change was real.
    const full = [twoAudiences(), changed].map(fixture => reader(fixture, EXTENDED).answer(requests("t1")[7]).data);
    expect(full[0]).not.toEqual(full[1]);
  });

  test("gets the way round when the short cut is hidden, and no hint that there is one", () => {
    const shortcut = twoAudiences(drafts => {
      Object.assign(drafts[3].items!, { r1: { label: "Receptor 1", type: "Receptor" }, plain: { label: "Émile–Unclassified" } });
      drafts[3].facts!.push(["r1", "near", "plain"]);
    });
    const between = { v: 1, op: "path", input: { from: "r1", to: "plain", hops: 20 } };
    const links = (engine: Engine) => (engine.answer(between) as Reply<"path">).data!.paths.map(path => path.length);
    expect(links(reader(shortcut))).toEqual([3]);
    expect(reader(shortcut).answer(between)).toEqual(reader(twoAudiences()).answer(between));
    expect(links(reader(shortcut, EXTENDED))).toEqual([1]);
  });

  test("never has hidden content in memory", () => {
    const { scope } = reader(twoAudiences());
    const memory = JSON.stringify([scope.graphs, scope.at, [...scope.at.codes], [...scope.at.descriptions], [...scope.at.notes]]);
    for (const text of HIDDEN) expect(memory).not.toContain(text);
    expect(memory).toContain("Receptor 10");
  });

  test("sees no graphs at all without a grant, and every question still gets a plain empty answer", () => {
    const engine = reader(twoAudiences(), []);
    expect(engine.answer(requests("t1")[2])).toMatchObject({ graphs: [], data: { items: [], types: [] }, total: 0, complete: true });
    expect(engine.answer(requests("t1")[6])).toEqual(engine.answer(requests("secret")[6]));
  });
});

describe("a graph is readable only", () => {
  const { manifest } = twoAudiences();
  const ids = (granted: string[], change: (graphs: Record<string, GraphEntry>) => void = () => {}, quarantined: string[] = []) => {
    const copy = structuredClone(manifest);
    change(Object.fromEntries(copy.graphs.map(graph => [graph.id, graph])));
    return readable(copy, granted, quarantined).map(graph => graph.id);
  };

  test("with everything it rests on", () => {
    expect(ids(EXTENDED)).toEqual(["a", "a-calculated", "b", "b-calculated", "terms"]);
    expect(ids(["a", "a-calculated"])).toEqual([]);
    expect(ids(["terms", "a-calculated"])).toEqual(["terms"]);
    expect(ids(["terms", "b", "a-calculated"])).toEqual(["b", "terms"]);
    expect(ids(["*", "Terms", ""])).toEqual([]);
  });

  test("when it is released and not quarantined", () => {
    for (const state of ["staged", "quarantined", "unheard-of"]) {
      expect(ids(STANDARD, graphs => { Object.assign(graphs.a, { state }); })).toEqual(["terms"]);
    }
    expect(ids(EXTENDED, undefined, ["a"])).toEqual(["b", "b-calculated", "terms"]);
    expect(ids(EXTENDED, undefined, ["terms"])).toEqual([]);
  });

  test("when its evidence is exactly what it was built from", () => {
    expect(ids(STANDARD, ({ a }) => { a.sha256 = "changed"; })).toEqual(["a", "terms"]);
    expect(ids(STANDARD, graphs => { graphs["a-calculated"].audience = "extended"; })).toEqual(["a", "terms"]);
    expect(ids(STANDARD, graphs => { graphs["a-calculated"].kind = "Original"; })).toEqual(["a", "terms"]);
    expect(ids(EXTENDED, graphs => { graphs["b-calculated"].requires.push(graphs["a-calculated"].requires[0]); })).not.toContain("b-calculated");
    expect(ids(STANDARD, ({ a }) => { a.requires = []; })).toEqual(["terms"]);
  });
});

describe("an unusable release is refused as a whole", () => {
  const refuse = (change: (file: GraphFile, entry: GraphEntry) => void, graph = "a", policy: Policy = openPolicy) => {
    const fixture = twoAudiences();
    const entry = fixture.manifest.graphs.find(({ id }) => id === graph)!;
    const file = structuredClone(fixture.files.get(entry.sha256)!);
    change(file, entry);
    fixture.files.set(entry.sha256, file);
    expect(() => open(fixture, STANDARD, policy)).toThrow(new RegExp(`^${graph}: `));
  };
  const policy = (prohibited: Partial<Policy["prohibited"]>): Policy => ({ v: 1, prohibited: { predicates: [], patterns: [], ...prohibited } });

  test("when a file doesn't match its manifest", () => {
    refuse((_, entry) => { entry.counts.items++; });
    refuse((_, entry) => { entry.counts.facts++; });
    refuse(file => { file.notes = []; });
    refuse(file => { file.v = 2 as 1; });
  });

  test("when a fact is repeated, out of order or points nowhere", () => {
    refuse(file => { file.facts.splice(3, 3, ...file.facts.slice(0, 3)); });
    refuse(file => { file.facts[file.facts.length - 1] = 999; });
    refuse(file => { file.types[0] = 0; });
    refuse(file => { file.terms[0] = "https://example.org/t1"; });
  });

  test("when a proof is missing, incomplete or has a gap", () => {
    refuse(file => { delete file.proofs; }, "a-calculated");
    refuse(file => { file.proofs!.pop(); }, "a-calculated");
    refuse(file => { file.proofs![0][1] = []; }, "a-calculated");
    refuse(file => { file.proofs![0][2] = [999]; }, "a-calculated");
    refuse(file => { file.proofs![0][1] = [999]; }, "a-calculated");
    refuse(file => { file.proofs = []; });
  });

  test("when a proof runs in a circle or miscounts its steps", () => {
    const { a } = Object.fromEntries(twoAudiences().manifest.graphs.map(graph => [graph.id, graph.counts]));
    const [first, second] = [a.facts + a.values, a.facts + a.values + 1];
    // Each could rest on the other, but only if both had more steps than the other.
    refuse(file => { file.proofs![0] = [file.proofs![0][0], [second], [], 2]; file.proofs![1] = [file.proofs![1][0], [first], [], 2]; }, "a-calculated");
    refuse(file => { file.proofs![0] = [file.proofs![0][0], [first], [], 2]; }, "a-calculated");
    refuse(file => { file.proofs![0] = [file.proofs![0][0], [second], [], 3]; }, "a-calculated");
    refuse(file => { file.proofs![0][3] = 2; }, "a-calculated");
  });

  test("when it names something that only another audience's graph declares", () => {
    const leaky = (drafts: Draft[]) => { drafts[1].facts!.push(["t2", "recorded", "secret"]); };
    expect(() => open(twoAudiences(leaky), STANDARD)).toThrow("a: mentions a term that neither it nor its ontology declares");
    expect(() => open(twoAudiences(leaky), EXTENDED)).toThrow();
  });

  test("when it holds content the policy forbids, wherever that is", () => {
    refuse(() => {}, "terms", policy({ predicates: ["https://example.org/terms#status"] }));
    for (const pattern of ["^Émile", "T-00\\d", "Archived", "No allele"]) refuse(() => {}, "a", policy({ patterns: [pattern] }));
  });

  test("without naming anything from the data in the message", () => {
    const fixture = twoAudiences();
    try {
      open(fixture, STANDARD, policy({ patterns: ["Archived"] }));
      throw new Error("Accepted");
    } catch (error) {
      expect(String(error)).toBe("Error: a: contains prohibited text");
    }
  });
});

test("a class that a rule worked out is used, and marked as calculated", () => {
  const fixture = build([
    { id: "terms", role: "ontology",
      items: { Broad: { label: "Broad", category: "class" }, Narrow: { label: "Narrow", category: "class" },
        rdf_type: { label: "Type", category: "relationship" }, rdfs_subClassOf: { label: "Kind of", category: "relationship" },
        link: { label: "Link", category: "relationship" }, rdfs_range: { label: "Leads to", category: "relationship" },
        rule_range: { label: "Range", category: "rule" } },
      facts: [["Narrow", "rdfs_subClassOf", "Broad"], ["link", "rdfs_range", "Narrow"]] },
    { id: "a", role: "records", requires: ["terms"], entry: { audience: "x" },
      items: { x: { label: "X" }, y: { label: "Y" } }, facts: [["x", "link", "y"]] },
    { id: "ac", role: "conclusions", requires: ["a", "terms"], entry: { audience: "x" },
      facts: [["y", "rdf_type", "Broad"], ["y", "rdf_type", "Narrow"]],
      proofs: [["rule_range", [["x", "link", "y"]], [["link", "rdfs_range", "Narrow"], ["Narrow", "rdfs_subClassOf", "Broad"]]],
        ["rule_range", [["x", "link", "y"]], [["link", "rdfs_range", "Narrow"]]]] },
  ]);
  const engine = reader(fixture, ["terms", "a", "ac"]);
  expect(engine.answer({ v: 1, op: "describe", input: { id: "y" } }).data)
    .toMatchObject({ item: { type: "Narrow", typeCalculated: true }, types: [{ kind: "Calculated" }, { kind: "Calculated" }] });
  expect(engine.answer({ v: 1, op: "describe", input: { id: "x" } }).data).toMatchObject({ item: { typeLabel: "No recorded class" } });
  // Without the conclusions there is no class, and no sign that one could be worked out.
  expect(reader(fixture, ["terms", "a"]).answer({ v: 1, op: "describe", input: { id: "y" } }).data).toMatchObject({ item: { typeLabel: "No recorded class" }, types: [] });
});
