import { expect, test } from "bun:test";
import type { Inputs, Op, Reply } from "../contract.ts";
import type { Bundle, Partition } from "../snapshot.ts";
import { execute, prepare, type Scope } from "./index.ts";
import { digest } from "./scope.ts";
import { compare } from "./diff.ts";

const time = "2030-01-01T00:00:00Z";
function graph(id: string, requires: string[] = []): Partition {
  return {
    id, origin: id, audience: id, state: "released", requires, kind: "Original",
    role: requires.length ? "records" : "ontology", version: "1",
    sourceAt: time, releasedAt: time, staleAt: time, checksum: "", count: 0,
    items: [], facts: [],
  };
}

function seal(g: Partition) {
  g.count = g.facts.length;
  g.checksum = digest({ items: g.items, facts: g.facts });
}

function fixture(size = 2): Bundle {
  const schema = graph("terms");
  schema.items = [
    { id: "type", label: "Type", category: "class", type: "class", typeLabel: "Class" },
    { id: "link", label: "Link", category: "relationship", type: "relationship", typeLabel: "Relationship" },
  ];
  seal(schema);
  const a = graph("a", ["terms"]);
  const b = graph("b", ["terms"]);
  for (const g of [a, b]) {
    g.items.push({ id: "seed", label: "Seed", type: "type", typeLabel: "Type", category: "entity" });
    for (let i = 0; i < (g === a ? size : 2); i++) {
      const o = i === 0 ? "shared" : g.id + i;
      const s = "seed";
      const p = "link";
      g.items.push({ id: o, label: "Object " + o, type: "type", typeLabel: "Type", category: "entity" });
      g.facts.push({ s, p, o, id: digest([g.id, g.version, s, p, o, null, false]) });
    }
    seal(g);
  }
  return { v: 1, release: "1", mapping: "1", reasoner: "1", ontology: "1",
    validation: "passed", graphs: [schema, a, b], rdfChecksum: "" };
}

function rpc<K extends Op>(scope: Scope, op: K, input: Inputs[K]): Reply<K> {
  return execute(scope, { v: 1, op, input }) as Reply<K>;
}
const scope = prepare(fixture(), ["terms", "a", "b"], []);
const narrow = prepare(fixture(), ["terms", "a"], []);
const link = { id: "seed", direction: "out", predicate: "link" } as const;

test("filter and deduplicate by distinct neighbour before paging, preserving parallel evidence", () => {
  const result = rpc(scope, "expand", { ...link, limit: 1 });
  expect(result).toMatchObject({ returned: 1, total: 3, reason: "page", complete: false, truncated: true });
  expect(result.data?.edges.map(e => e.graph)).toEqual(["a", "b"]);
  const rest = rpc(scope, "expand", { ...link, cursor: result.next, limit: 1 });
  expect(rest.data?.edges[0].graph).toBe("a");
  for (const origin of ["a", "b"]) {
    const groups = rpc(scope, "relationshipCounts", { id: link.id, origin, type: "type" });
    expect(groups.data?.groups[0].count).toBe(2);
    const edges = rpc(scope, "expand", { ...link, origin, type: "type" });
    expect(edges.data?.edges.map(e => e.graph)).toEqual([origin, origin]);
  }
  expect(rpc(scope, "search", { text: "shared" }).total).toBe(1);
  expect(rpc(scope, "search", { text: "shared", origin: "b" }).data?.items[0].graph).toBe("b");
  expect(rpc(scope, "search", { text: "shared", type: "absent" }).total).toBe(0);
  expect(rpc(scope, "relationshipCounts", { id: "shared" }).data?.groups[0]).toMatchObject({
    direction: "in", count: 1,
  });
});

test("hidden updates do not alter any status, label, order, count, warning or cursor scope", () => {
  const changed = fixture();
  const hidden = changed.graphs[2];
  hidden.staleAt = "2021-01-01T00:00:00Z";
  hidden.version = "new";
  hidden.items[1].label = "Changed";
  // A quarantined partition must not be opened even to verify its checksum.
  hidden.state = "quarantined";
  const updated = prepare(changed, ["terms", "a", "b"], []);
  for (const [op, input] of [
    ["catalog", {}], ["search", { text: "" }], ["describe", { id: "seed" }],
    ["relationshipCounts", { id: "seed" }], ["expand", link], ["definitions", { id: "type" }],
    ["pattern", { type: "type", direction: "out", predicate: "link", min: 1 }],
    ["explain", { id: "hidden" }], ["path", { from: "seed", to: "b1", depth: 4 }],
  ] as const) {
    const original = execute(narrow, { op, v: 1, input });
    expect(execute(updated, { op, v: 1, input })).toEqual(original);
    expect(JSON.stringify(original)).not.toContain("Changed");
  }
  expect(rpc(narrow, "describe", { id: "b1" })).toEqual(rpc(narrow, "describe", { id: "invented" }));
  const denied = prepare(fixture(), [], []);
  expect(rpc(denied, "search", { text: "" }).data?.items).toEqual([]);
  expect(rpc(denied, "describe", { id: "seed" }).reason).toBe("not-found");
  expect(prepare(fixture(), ["a", "b"], []).graphs).toHaveLength(0);
});

test("cursor binding rejects tampering, changed scope, changed operation or changed filters", () => {
  const first = rpc(scope, "expand", { ...link, limit: 1 });
  const input = { ...link, limit: 1, cursor: first.next };
  expect(rpc(narrow, "expand", input).reason).toBe("expired");
  expect(rpc(scope, "expand", { ...input, origin: "b" }).reason).toBe("expired");
  expect(rpc(scope, "expand", { ...input, cursor: first.next + "x" }).reason).toBe("expired");
  expect(rpc(scope, "search", { text: "", cursor: first.next }).reason).toBe("expired");
  expect(execute(narrow, { v: 1, op: "expand", input: link, snapshot: scope.snapshot }).reason).toBe("expired");
});

test("reject unsafe, malformed and arbitrarily large requests", () => {
  const request = { v: 1, op: "expand", input: link };
  for (const invalid of [
    null, [], {}, { ...request, v: 2 }, { ...request, op: "constructor" }, { ...request, op: "update" },
    { ...request, input: null }, { ...request, query: "SERVICE" }, { ...request, snapshot: [] },
    { ...request, op: "search", input: { text: "* { }" } },
    { ...request, op: "path", input: { from: "seed", to: "shared", depth: 5 } },
    ...[{ limit: 501 }, { limit: 0 }, { limit: 1.5 }, { limit: "25" }, { graphs: [] },
      { id: "http://example.org/" }, { direction: "both" }, { query: "DELETE" }]
      .map(extra => ({ ...request, input: { ...link, ...extra } })),
  ]) expect(execute(scope, invalid).reason).toBe("invalid");
  expect(execute(scope, request, AbortSignal.abort()).reason).toBe("cancelled");
  expect(execute(scope, request, AbortSignal.abort(new DOMException("", "TimeoutError"))).reason).toBe("timeout");
});

test("hard node and byte ceilings never convert partial pages to full results", () => {
  const bundle = fixture(501);
  const limits = prepare(bundle, ["terms", "a"], []);
  expect(rpc(limits, "expand", { ...link, limit: 500 })).toMatchObject({
    returned: 500, total: 501, reason: "page", truncated: true,
  });
  const graph = bundle.graphs[1];
  for (const item of graph.items) item.description = "x".repeat(2048);
  seal(graph);
  const reduced = rpc(prepare(bundle, ["terms", "a"], []), "expand", { ...link, limit: 500 });
  expect(reduced).toMatchObject({ reason: "bytes", complete: false, truncated: true });
  expect(reduced.next).toBeTruthy();
  expect(Buffer.byteLength(JSON.stringify(reduced))).toBeLessThanOrEqual(2 * 1024 * 1024);
});

test("comparison excludes changes in access and caps reported changes", () => {
  expect(compare(scope, narrow, "seed")?.changes).toHaveLength(0);
  expect(compare(scope, narrow, "seed")?.before).toBe(compare(narrow, narrow, "seed")?.before);
  expect(compare(narrow, scope, "seed")?.before).toBe(compare(narrow, narrow, "seed")?.before);
  expect(compare(narrow, scope, "b1")).toBeUndefined();
  const larger = prepare(fixture(103), ["terms", "a"], []);
  const added = compare(larger, narrow, "seed");
  expect(added?.truncated).toBe(true);
  expect(added?.changes).toHaveLength(100);
  expect(added?.changes.every(c => c.change === "Added")).toBe(true);
  expect(compare(narrow, larger, "seed")?.changes.every(c => c.change === "Removed")).toBe(true);
});

test("corrupt, mislabelled or prohibited partitions fail closed", () => {
  const grants = ["terms", "a"];
  expect(() => prepare(fixture(), grants, ["link"])).toThrow();
  for (const change of [{ kind: "Calculated" }, { count: 10 }, { checksum: "bad" }]) {
    const bundle = fixture();
    Object.assign(bundle.graphs[1], change);
    expect(() => prepare(bundle, grants, [])).toThrow();
  }
});
