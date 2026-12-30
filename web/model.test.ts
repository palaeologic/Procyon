import { expect, test } from "bun:test";
import type { Fact, Item, Reply } from "../contract";
import { append, coordinates, include, keyFor, start, toView } from "./model";

const node = (id: string): Item => ({
  id, type: "type", label: id, typeLabel: "Type", kind: "Original", category: "entity", graph: "a",
});
const seed = node("n");
const plan = { id: seed.id, direction: "out" as const, predicate: "r", origin: "Origin" };
const fact = (id: string, object: string): Fact => ({
  id, kind: "Original", graph: "a", subject: seed, predicate: node("r"), object: node(object),
});
function page(edges: Fact[], next?: string): Reply<"expand"> {
  return { data: { edges }, complete: !next, v: 1, total: 2, next, stale: false,
    returned: edges.length, truncated: !!next, snapshot: "s", graphs: [] };
}

test("parallel supporting facts share one node, with a precise paged count", () => {
  const first = append(start(seed), plan, page([fact("e", "b"), fact("f", "b")], "more"));
  const last = append(first, plan, page([fact("g", "c")]));
  expect(first.edges).toHaveLength(2);
  expect(first.nodes).toHaveLength(2);
  expect(first.pages.get(keyFor(plan))?.shown).toBe(1);
  expect(last.pages.get(keyFor(plan))?.shown).toBe(2);
  expect(last.pages.get(keyFor(plan))?.incomplete).toBe(false);
  expect(last.pages.has(keyFor({ ...plan, origin: "Other" }))).toBe(false);
  expect(toView(last, true)).toEqual({ seed: "n", table: true, steps: [{ ...plan, pages: 2 }], layout: "radial" });
  expect(JSON.stringify(toView(last, false))).not.toContain("more");
});

test("reusing a premise keeps a single edge and does not mutate prior history", () => {
  const state = start(seed);
  const known = include(state, [fact("e", "b")]);
  expect(include(known, [fact("e", "b")]).edges).toEqual(known.edges);
  expect(state.edges).toHaveLength(0);
});

test("layouts assign every hub neighbour its own finite coordinates", () => {
  const state = include(start(seed), Array.from({ length: 1999 }, (_, i) => fact("f" + i, "n" + i)));
  for (const layout of ["grid", "layers", "radial"] as const) {
    const points = [...coordinates({ ...state, layout }).values()];
    expect(new Set(points.map(({ x, y }) => x + "," + y)).size).toBe(2000);
    expect(points.every(({ x, y }) => Number.isFinite(x) && Number.isFinite(y))).toBe(true);
  }
});
