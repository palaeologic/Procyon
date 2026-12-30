import { describe, expect, test } from "bun:test";
import { LIMITS, type Fact, type Inputs, type Item, type Reply } from "../contract/explorer";
import { Engine } from "../engine/index";
import { build, open, STANDARD, twoAudiences } from "../engine/fixture";
import { isView, visible } from "../engine/view";
import { collapse, contents, expand, firstPath, hide, move, relayout, replay, roomFor, showEvidence, showPath, start, stopsOf, toView, type Ask, type Plan, type Workspace } from "./workspace";

const engine = new Engine(open(twoAudiences(), STANDARD), "test");
const ask: Ask = async (op, input) => engine.answer({ v: 1, op, input }) as Reply<typeof op>;
const seed = (await ask("describe", { id: "t1" })).data!.item;
const recorded: Plan = { id: "t1", predicate: "recorded", direction: "out" };
const associated: Plan = { ...recorded, predicate: "associated" };
const page = (plan: Plan, input: Partial<Inputs["expand"]> = {}) => ask("expand", { ...plan, ...input });
const ids = (work: Workspace) => contents(work).items.map(item => item.id);

describe("a workspace", () => {
  test("shows an item once, however many links lead to it", async () => {
    const work = expand(expand(start(seed), recorded, await page(recorded)), associated, await page(associated));
    expect(ids(work)).toEqual(["t1", "r1", "r2", "r10"]);
    expect(contents(work).facts).toHaveLength(5);
    expect(new Set([...work.positions.values()].map(({ x, y }) => `${x},${y}`)).size).toBe(4);
  });

  test("counts neighbours over pages, and offers the rest until there is none", async () => {
    const first = await page(recorded, { limit: 2 });
    const one = expand(start(seed), recorded, first);
    expect(contents(one).more).toMatchObject([{ left: 1, expansion: { shown: 2, total: 3, reason: "page" } }]);
    const two = expand(one, recorded, await page(recorded, { limit: 2, cursor: first.next }));
    expect(contents(two).more).toEqual([]);
    expect(two.expansions).toMatchObject([{ shown: 3, total: 3 }]);
    expect(two.expansions[0].reason).toBeUndefined();
    // The first page stays where it was.
    for (const id of ["t1", "r1", "r2"]) expect(two.positions.get(id)).toEqual(one.positions.get(id)!);
    // And the workspace before it is untouched, so undo works.
    expect(contents(one).items).toHaveLength(3);
  });

  test("takes a relationship off again without losing what another one brought in", async () => {
    const both = expand(expand(start(seed), recorded, await page(recorded)), associated, await page(associated));
    expect(ids(collapse(both, recorded))).toEqual(["t1", "r1", "r2"]);
    expect(ids(collapse(collapse(both, recorded), associated))).toEqual(["t1"]);
  });

  test("hides an item with its links until it is asked for again, and never the starting point", async () => {
    const work = hide(expand(start(seed), recorded, await page(recorded)), "r1");
    expect(ids(work)).toEqual(["t1", "r2", "r10"]);
    expect(ids(hide(work, "t1"))).toContain("t1");
    expect(ids(expand(work, associated, await page(associated)))).toContain("r1");
  });

  test("leaves values out of the drawing", () => {
    const value: Fact = { id: "x", graph: "a", kind: "Original", subject: seed, predicate: { ...seed, id: "status" } as Item, object: { value: "Recorded" } };
    expect(contents(showEvidence(start(seed), "x", [value])).facts).toEqual([]);
  });
});

test("a path is told from its start, whichever way each link was recorded", async () => {
  const input = { from: "plain", to: "r1", hops: 20 };
  const [facts] = (await ask("path", input)).data!.paths;
  expect(stopsOf({ input, facts }).map(({ item, fact, onward }) => [item.id, fact?.id, onward])).toEqual([
    ["plain", "a/r10/near/plain", false], ["r10", "a/t1/recorded/r10", false], ["t1", "a/t1/recorded/r1", true], ["r1", undefined, undefined],
  ]);
});

test("another path of the same length is drawn as if the first had never been there", () => {
  const twice = new Engine(open(build([
    { id: "terms", role: "ontology", items: { link: { label: "Link", category: "relationship" } } },
    { id: "a", role: "records", requires: ["terms"], items: Object.fromEntries(["a", "b1", "b2", "c1", "c2", "d"].map(id => [id, { label: id }])),
      facts: ["1", "2"].flatMap(way => [["a", "link", "b" + way], ["b" + way, "link", "c" + way], ["c" + way, "link", "d"]] as [string, string, string][]) },
  ]), ["terms", "a"]), "test");
  const input = { from: "a", to: "d", hops: 20 }, path = firstPath(input, twice.answer({ v: 1, op: "path", input }) as Reply<"path">)!;
  const alone = start(path.facts[0].subject), second = { ...path, facts: path.choices[1] };
  const work = showPath(showPath(alone, path), second);
  expect(ids(work)).toEqual(["a", "b2", "c2", "d"]);
  expect(work.positions).toEqual(showPath(alone, second).positions);
});

describe("a saved view", () => {
  test("holds valid instructions and nothing that was found", async () => {
    let work = expand(start(seed), recorded, await page(recorded));
    work = move(hide(work, "r2"), "r1", { x: 12.4, y: -7.6 });
    const view = toView(work, "table");
    expect(isView(view)).toBe(true);
    expect(view).toEqual({
      v: 1, seed: "t1", layout: "radial", table: true, steps: [{ ...recorded, pages: 1 }], positions: { r1: [12, -8] }, hidden: ["r2"],
    });
    expect(JSON.stringify(view)).not.toMatch(/Target|Receptor|total|shown/);
    // A view of the map stays one, for whoever opens it.
    const mapped = toView(work, "map");
    expect(isView(mapped)).toBe(true);
    expect(visible(engine.scope, mapped)).toMatchObject({ table: false, map: true });
    expect(isView({ ...mapped, map: false })).toBe(false);
  });

  test("replays to the same canvas", async () => {
    const proof = (await ask("explain", { id: "a-calculated/t1/associated/r1" })).data!.proof;
    const input = { from: "r1", to: "plain", hops: 4 };
    const path = firstPath(input, await ask("path", input))!;
    let work = expand(start(seed), recorded, await page(recorded));
    work = move(hide(showEvidence(showPath(work, path), "a-calculated/t1/associated/r1", proof.premises), "r2"), "r1", { x: 300, y: 40 });
    const again = await replay(toView(work, "graph"), ask) as Workspace;
    expect(contents(again)).toEqual(contents(work));
    expect(toView(again, "graph")).toEqual(toView(work, "graph"));
    const grid = relayout(work, "grid");
    expect((await replay(toView(grid, "graph"), ask) as Workspace).positions).toEqual(new Map(grid.positions));
  });

  test("skips what is gone, and says so when the start is", async () => {
    const view = toView(start(seed), "graph");
    const work = await replay({ ...view, steps: [{ ...recorded, id: "gone", pages: 1 }, { ...recorded, pages: 3 }] }, ask) as Workspace;
    expect(ids(work)).toHaveLength(4);
    expect(await replay({ ...view, seed: "gone" }, ask)).toBeUndefined();
  });
});

describe("a hub with thousands of neighbours", () => {
  const receptors = Array.from({ length: 2600 }, (_, i) => "r" + i);
  const big = new Engine(open(build([
    { id: "terms", role: "ontology", items: { link: { label: "Link", category: "relationship" } } },
    { id: "a", role: "records", requires: ["terms"], items: Object.fromEntries(["hub", ...receptors].map(id => [id, { label: id }])), facts: receptors.map(r => ["hub", "link", r]) },
  ]), ["terms", "a"]), "test");
  let asked: Inputs["expand"][] = [];
  const askBig: Ask = async (op, input) => {
    if (op === "expand") asked.push(input as Inputs["expand"]);
    return big.answer({ v: 1, op, input }) as Reply<typeof op>;
  };
  const hub: Plan = { id: "hub", predicate: "link", direction: "out" };
  const more = async (work: Workspace, limit: number) =>
    expand(work, hub, await askBig("expand", { ...hub, limit, cursor: work.expansions[0]?.next }));

  test("looks the same page by page, all at once and in a view opened again", async () => {
    const [first] = [start((await askBig("describe", { id: "hub" })).data!.item)];
    let slowly = first;
    for (let i = 0; i < 8; i++) slowly = await more(slowly, 25);
    const quickly = await more(await more(first, 25), 175);
    expect(contents(slowly)).toMatchObject({ items: { length: 201 }, more: [{ left: 2400 }] });
    expect(quickly.positions).toEqual(slowly.positions);
    asked = [];
    const again = await replay(toView(slowly, "graph"), askBig) as Workspace;
    expect(asked).toHaveLength(1);
    expect(again.positions).toEqual(slowly.positions);
    // And it goes on from there in pages of the usual size.
    expect(contents(await more(again, 25)).items).toHaveLength(226);
  });

  test("fills the graph up to its limit, and never past it", async () => {
    const view = { ...toView(start((await askBig("describe", { id: "hub" })).data!.item), "graph"), steps: [{ ...hub, pages: 80 }] };
    asked = [];
    const work = await replay(view, askBig) as Workspace;
    expect(asked.map(({ limit }) => limit)).toEqual([500, 500, 500, 499]);
    expect(contents(work).items).toHaveLength(LIMITS.graph);
    expect(roomFor(work, hub)).toBe(0);
    expect(isView(toView(work, "graph"))).toBe(true);
    const crowded = { ...start(work.seed), expansions: Array.from({ length: LIMITS.steps }, () => ({ plan: hub, facts: [], shown: 0 })) };
    expect(roomFor(crowded, { ...hub, direction: "in" })).toBe(0);
    expect(roomFor(crowded, hub)).toBe(LIMITS.graph - 1);
  });
});
