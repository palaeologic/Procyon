import { describe, expect, test } from "bun:test";
import { arrange, ITEM, settle, type Pair, type Position } from "./layout";

const names = (prefix: string, count: number) => Array.from({ length: count }, (_, i) => prefix + i);
const star = (center: string, others: string[]): Pair[] => others.map(other => [center, other]);
function overlaps(positions: Iterable<Position>) {
  const all = [...positions];
  return all.some((a, i) => all.slice(i + 1).some(b => Math.abs(a.x - b.x) < ITEM.width && Math.abs(a.y - b.y) < ITEM.height));
}
const spread = (positions: Position[]) => [positions.map(p => p.x), positions.map(p => p.y)].map(axis => Math.max(...axis) - Math.min(...axis));

describe("the layout", () => {
  test("never overlaps items, however many there are", () => {
    for (const layout of ["radial", "layers", "grid"] as const) {
      for (const count of [1, 2, 9, 25, 26, 120, 700]) {
        const others = names("n", count);
        const positions = arrange(layout, "seed", ["seed", ...others], star("seed", others));
        expect(positions.size).toBe(count + 1);
        expect(overlaps(positions.values())).toBe(false);
      }
    }
  });

  test("keeps a first page of 25 neighbours small enough to read", () => {
    const others = names("n", 25);
    const [width, height] = spread([...arrange("radial", "seed", ["seed", ...others], star("seed", others)).values()]);
    // Fits a 760 by 600 canvas at full size, which keeps labels at the size they were designed for.
    expect(width + ITEM.width).toBeLessThan(760);
    expect(height + ITEM.height).toBeLessThan(600);
  });

  test("starts at the top and goes clockwise", () => {
    const others = names("n", 4);
    const at = arrange("radial", "seed", ["seed", ...others], star("seed", others));
    const [top, right, bottom, left] = others.map(id => at.get(id)!);
    expect(top.y).toBeLessThan(right.y);
    expect(right.x).toBeGreaterThan(0);
    expect(bottom.y).toBeGreaterThan(right.y);
    expect(left.x).toBeLessThan(0);
  });

  test("doesn't move anything that already has a place when more arrives", () => {
    const first = names("n", 25), more = names("m", 14);
    const pairs = star("seed", first);
    const before = arrange("radial", "seed", ["seed", ...first], pairs);
    const after = settle(before, "seed", ["seed", ...first, ...more], [...pairs, ...star("n3", more)]);
    for (const [id, position] of before) expect(after.get(id)).toEqual(position);
    expect(after.size).toBe(40);
    expect(overlaps(after.values())).toBe(false);
    // The new ones gather on the outer side of the item they belong to.
    const anchor = before.get("n3")!;
    expect(more.every(id => after.get(id)!.x * anchor.x + after.get(id)!.y * anchor.y > 0)).toBe(true);
  });

  test("gives the same places every time, and a place to items that nothing links to", () => {
    const run = () => settle(new Map(), "seed", ["seed", "a", "loose"], [["seed", "a"]]);
    expect(run()).toEqual(run());
    expect(run().size).toBe(3);
    expect(overlaps(run().values())).toBe(false);
  });

  describe("a chain of 20 links", () => {
    const chain = names("c", 21), pairs = chain.slice(1).map((id, i): Pair => [chain[i], id]);
    /** The farthest that two neighbours in the chain are from each other. */
    const longest = (at: ReadonlyMap<string, Position>) => Math.max(...pairs.map(([a, b]) => Math.hypot(at.get(a)!.x - at.get(b)!.x, at.get(a)!.y - at.get(b)!.y)));

    test("goes to and fro in rows that a laptop shows at a readable size", () => {
      for (const layout of ["radial", "layers"] as const) {
        const at = arrange(layout, "c0", chain, pairs);
        const [width, height] = spread([...at.values()]);
        expect(width + ITEM.width).toBeLessThan(760);
        expect(height + ITEM.height).toBeLessThan(600);
        expect(longest(at)).toBeLessThan(210);
        expect(overlaps(at.values())).toBe(false);
      }
    });

    test("needs no sideways scrolling on a phone", () => {
      const wide = globalThis.innerWidth;
      globalThis.innerWidth = 320;
      const at = arrange("radial", "c0", chain, pairs);
      globalThis.innerWidth = wide;
      expect((spread([...at.values()])[0] + ITEM.width) * 0.8).toBeLessThan(320 - 60);
      expect(longest(at)).toBeLessThan(210);
    });

    test("finds room beside a crowd without moving it, also when nothing links the two", () => {
      const crowd = names("n", 25), before = arrange("radial", "seed", ["seed", ...crowd], star("seed", crowd));
      for (const joined of [[["n3", "c0"]] as Pair[], []]) {
        const after = settle(before, "seed", ["seed", ...crowd, ...chain], [...star("seed", crowd), ...pairs, ...joined]);
        for (const [id, position] of before) expect(after.get(id)).toEqual(position);
        expect(overlaps(after.values())).toBe(false);
        expect(longest(after)).toBeLessThan(joined.length ? 1000 : 210);
        expect(after.size).toBe(47);
      }
    });
  });

  test("stays quick at 2,000 items", () => {
    const first = names("n", 500), rest = names("m", 1500);
    const pairs = [...star("seed", first), ...rest.map((id, i): Pair => ["n" + i % 40, id])];
    const start = performance.now();
    const positions = arrange("radial", "seed", ["seed", ...first, ...rest], pairs);
    expect(performance.now() - start).toBeLessThan(1000);
    expect(positions.size).toBe(2001);
    expect(overlaps(positions.values())).toBe(false);
  });
});
