import { describe, expect, test } from "bun:test";
import type { Reply } from "../contract/explorer.ts";
import type { GraphEntry, GraphFile, Policy } from "../contract/release.ts";
import { Engine } from "./index.ts";
import { build, EXTENDED, history, open, openPolicy, publish, severalSources, STANDARD, twoAudiences, type Draft, type Fixture } from "./fixture.ts";
import { load } from "./load.ts";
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

describe("conclusions that rest on several sources", () => {
  const ALL = ["cells", "joint", "lab", "terms"];
  /** Everything that can be asked, about each of these records and in general. */
  const questions = ["m1", "s1", "c1", "p1", "both", "ghost"].flatMap(id => [
    { op: "catalog", input: {} }, { op: "schema", input: {} }, { op: "search", input: { text: "" } }, { op: "search", input: { text: "", type: "Cell" } },
    { op: "search", input: { text: id } }, { op: "search", input: { text: "", origin: "Origin of joint" } }, { op: "search", input: { text: "", origin: "Origin of cells" } },
    { op: "describe", input: { id } }, { op: "relationshipCounts", input: { id } }, { op: "definitions", input: { id: "expresses" } }, { op: "definitions", input: { id: "rule_gene" } },
    { op: "expand", input: { id, predicate: "expresses", direction: "in" } }, { op: "expand", input: { id, predicate: "owl_sameAs", direction: "out" } },
    { op: "explain", input: { id: "joint/m1/owl_sameAs/p1" } }, { op: "explain", input: { id: "joint/c1/expresses/m1" } }, { op: "changes", input: { id } }, { op: "changes", input: {} },
    { op: "path", input: { from: id, to: "m1", hops: 20 } }, { op: "path", input: { from: "s1", to: id, hops: 20 } },
    { op: "pattern", input: { type: "Cell", where: [{ predicate: "expresses", direction: "out" }] } },
    { op: "totals", input: { type: "Cell", where: [], by: [{ by: "record", along: [{ predicate: "expresses", direction: "out" }] }] } },
  ]).map(request => ({ v: 1, ...request }));
  const answers = (fixture: Fixture, granted: string[]) => {
    const engine = new Engine(open(fixture, granted), "secret of this process", history(fixture, granted));
    return questions.map(question => JSON.stringify(engine.answer(question)));
  };
  /** The same release, as if the other source had never been there. */
  const without = (...hidden: string[]) => severalSources(drafts => { drafts.splice(0, drafts.length, ...drafts.filter(({ id }) => !hidden.includes(id))); });

  test("leave no trace for someone who may read only one of them, whatever else was granted", () => {
    for (const [mine, other] of [["lab", "cells"], ["cells", "lab"]]) {
      for (const granted of [["terms", mine], ["terms", mine, "joint"]]) {
        expect(answers(severalSources(), granted)).toEqual(answers(without(other, "joint"), ["terms", mine]));
      }
    }
    // Everyone who may read all of it sees that there is something to hide.
    const engine = reader(severalSources(), ALL);
    expect(engine.answer({ v: 1, op: "describe", input: { id: "m1" } }).data).toMatchObject({ notes: [{ graph: "joint", reason: "contradiction" }] });
    const { scope } = reader(severalSources(), ["terms", "lab", "joint"]);
    const memory = JSON.stringify([scope.graphs, scope.at, [...scope.at.notes], [...scope.at.descriptions]]);
    for (const text of ["CD3", "p1", "From the ontology", "joint", "Only both"]) expect(memory).not.toContain(text);
  });

  test("leave no trace when the hidden source and everything that rests on it changes", () => {
    const later = publish(severalSources(), severalSources(drafts => {
      drafts[1].items!.c1.label = "Another hidden name";
      drafts[1].facts!.push(["p1", "expresses", "c1"]);
      drafts[1].entry = { ...drafts[1].entry, version: "3.0", releasedAt: "2031-01-01T00:00:00Z" };
      drafts[3].facts!.pop();
      drafts[3].proofs!.pop();
      drafts[3].entry = { ...drafts[3].entry, version: "3.0+7+1" };
    }));
    expect(answers(later, ["terms", "lab", "joint"])).toEqual(answers(severalSources(), ["terms", "lab"]));
    expect(answers(later, ALL)).not.toEqual(answers(severalSources(), ALL));
  });

  test("need every one of them, all with one audience and one ontology", () => {
    const { manifest } = severalSources();
    const readableWith = (change: (graphs: Record<string, GraphEntry>, all: GraphEntry[]) => void, quarantined: string[] = []) => {
      const { graphs } = structuredClone(manifest);
      change(Object.fromEntries(graphs.map(graph => [graph.id, graph])), graphs);
      return readable({ graphs }, graphs.map(({ id }) => id), quarantined).map(({ id }) => id);
    };
    expect(readableWith(() => {})).toEqual(ALL);
    const [neither, alone] = [["cells", "lab", "terms"], ["cells", "terms"]];
    expect(readableWith(({ cells }) => { cells.audience = "others"; })).toEqual(neither);
    expect(readableWith(({ cells, joint }) => { cells.audience = joint.audience = "others"; })).toEqual(neither);
    expect(readableWith(({ joint }) => { joint.requires.splice(1, 0, joint.requires[0]); })).toEqual(neither);
    expect(readableWith(({ joint }) => { joint.requires.pop(); })).toEqual(neither);
    expect(readableWith(({ joint }) => { joint.requires.splice(0, 2); })).toEqual(neither);
    expect(readableWith(({ lab }) => { lab.sha256 = "changed"; })).toEqual(neither);
    expect(readableWith(({ lab }) => { lab.state = "staged"; })).toEqual(alone);
    expect(readableWith(() => {}, ["lab"])).toEqual(alone);
    // Another ontology, of which the conclusions know nothing.
    expect(readableWith(({ lab, terms }, all) => {
      all.push({ ...terms, id: "words", sha256: "1" });
      lab.requires = [{ id: "words", sha256: "1" }];
    })).toEqual([...neither, "words"]);
  });

  test("are refused when they mix audiences, also if someone asks for exactly these graphs", () => {
    const { manifest, files } = severalSources(drafts => { drafts[1].entry!.audience = "others"; });
    expect(() => load(manifest.graphs.map(entry => ({ entry, file: files.get(entry.sha256)! })), openPolicy)).toThrow("joint: rests on another audience");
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
