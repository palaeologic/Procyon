import { expect, test } from "bun:test";
import type { Inputs, Op, Reply } from "../contract.ts";
import type { Bundle } from "../snapshot.ts";
import { execute, prepare, type Scope } from "./index.ts";
import { digest } from "./scope.ts";
import { compare } from "./diff.ts";

const bundle: Bundle = await Bun.file(".local/releases/current.json").json();
const standard = ["schema", "a", "ca"];
const all = [...standard, "b", "cb"];
const limited = prepare(bundle, standard, []);
const full = prepare(bundle, all, []);
const id = "target014";
const link = { id, predicate: "recordedReceptor", direction: "out" } as const;

function rpc<K extends Op>(scope: Scope, op: K, input: Inputs[K]): Reply<K> {
  return execute(scope, { v: 1, op, input }) as Reply<K>;
}

test("search, counts, expansion, patterns and review context all use the same release scope", () => {
  for (const [scope, count] of [[limited, 26], [full, 27]] as const) {
    expect(rpc(scope, "search", { text: "TARGET 014" }).data?.items[0].id).toBe(id);
    const groups = rpc(scope, "relationshipCounts", { id, type: "Receptor" });
    expect(groups.data?.groups.map(group => group.count)).toEqual([count, count]);
    const first = rpc(scope, "expand", link);
    expect(first).toMatchObject({ returned: 25, truncated: true, reason: "page", total: count });
    const rest = rpc(scope, "expand", { ...link, cursor: first.next });
    expect(rest).toMatchObject({ returned: count - 25, complete: true, total: count });
    expect(rest.data?.edges.every(f => f.kind === "Original")).toBe(true);
    const matches = rpc(scope, "pattern", {
      type: "Target", predicate: link.predicate, direction: "out", targetType: "Receptor", min: 27,
    });
    expect(matches.total).toBe(count === 27 ? 1 : 0);
    const info = rpc(scope, "describe", { id });
    expect(info.data?.attributes).toHaveLength(1);
    expect(info.data?.review).toHaveLength(2);
  }
  expect(rpc(limited, "search", { text: "Receptor 027" }).total).toBe(0);
  expect(rpc(full, "search", { text: "Receptor 027" }).total).toBe(1);
});

test("explanations retain Original leaves, ontology axioms, fingerprints and chain order", () => {
  const edges = rpc(limited, "expand", { ...link, predicate: "recordedAssociation" }).data!.edges;
  const fact = edges[0];
  expect(fact.kind).toBe("Calculated");
  const why = rpc(limited, "explain", { id: fact.id }).data!;
  expect(why.conclusion).toEqual(fact);
  expect(why.proof.premises.map(f => f.kind)).toEqual(["Original", "Original"]);
  expect(why.proof.premises.map(f => f.graph)).toEqual(["a", "schema"]);
  expect(why.proof.fingerprint).toMatch(/^[a-f0-9]{64}$/);
  expect(rpc(limited, "definitions", { id: why.proof.rule.id }).data?.facts.length).toBeGreaterThan(0);
  const chain = rpc(limited, "expand", { ...link, id: "collection01", predicate: "containedIn" })
    .data!.edges.find(f => typeof f.object !== "string" && f.object.id === "collection05")!;
  const trail = rpc(limited, "explain", { id: chain.id }).data!.proof.premises;
  expect(trail.slice(0, -1).map(f => f.subject.id)).toEqual([
    "collection01", "collection02", "collection03", "collection04",
  ]);
});

test("calculations are invisible without every required graph, and cannot point to another audience", () => {
  const privateFact = [...full.proofs.values()].find(x => x.conclusion.graph === "cb")!.conclusion;
  expect(rpc(limited, "explain", { id: privateFact.id })).toEqual(rpc(limited, "explain", { id: "unknown" }));
  expect(prepare(bundle, ["schema", "ca"], []).proofs.size).toBe(0);
  expect(prepare(bundle, ["a", "ca"], []).graphs).toHaveLength(0);
  const copy = structuredClone(bundle);
  const graph = copy.graphs.find(g => g.id === "ca")!;
  graph.audience = "unknown";
  expect(prepare(copy, all, []).graphs.some(g => g.id === "ca")).toBe(false);
  graph.audience = bundle.graphs.find(g => g.id === "ca")!.audience;
  const f = graph.facts[0];
  const proof = f.proof!;
  proof.premises[0] = copy.graphs.find(g => g.id === "b")!.facts[0].id;
  proof.fingerprint = digest(["v1", copy.release, copy.mapping, copy.reasoner, copy.ontology,
    graph.id, graph.version, f.id, proof.rule, proof.premises]);
  graph.checksum = digest({ items: graph.items, facts: graph.facts });
  expect(() => prepare(copy, all, [])).toThrow();
});

test("bounded paths preserve endpoint privacy and stop at the specified depth", () => {
  const query = { from: "receptor001", to: "receptor027", depth: 2 };
  expect(rpc(limited, "path", query)).toEqual(rpc(limited, "path", { ...query, to: "unknown" }));
  expect(rpc(full, "path", query).data?.edges).toHaveLength(2);
  expect(rpc(full, "path", { ...query, depth: 1 }).data?.edges).toEqual([]);
});

test("the two demo releases show only the added link and its calculated association", async () => {
  const prior: Bundle = await Bun.file(".local/releases/previous.json").json();
  const previous = prepare(prior, all, []);
  const result = compare(limited, previous, id)!;
  expect(result.changes.map(c => [c.change, c.fact.kind])).toEqual([
    ["Added", "Original"], ["Added", "Calculated"],
  ]);
  expect(result.changes.every(c => typeof c.fact.object !== "string" && c.fact.object.id === "receptor026")).toBe(true);
  expect(compare(previous, limited, id)?.changes.every(c => c.change === "Removed")).toBe(true);
});

test("changing versions alone creates no false differences", () => {
  const copy = structuredClone(bundle);
  const graph = copy.graphs.find(g => g.id === "a")!;
  graph.version += "-new";
  for (const fact of graph.facts) {
    fact.id = digest([graph.id, graph.version, fact.s, fact.p, fact.o ?? null, fact.value ?? null, fact.review ?? false]);
  }
  graph.checksum = digest({ items: graph.items, facts: graph.facts });
  const result = compare(prepare(copy, ["schema", "a"], []), limited, id);
  expect(result?.before).not.toEqual(result?.after);
  expect(result?.changes).toHaveLength(0);
});
