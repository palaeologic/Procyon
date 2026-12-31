import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { draw, fit, gather, isNearest, markSize, placeNames, project, readOutline, within, yardstick, zoomed } from "./atlas";

const size = { width: 760, height: 420 };
const place = (latitude: number, longitude: number, count = 1) => ({ ...project(latitude, longitude), count });

describe("the map", () => {
  test("puts north up, east right, and the poles at the edge", () => {
    expect(project(0, 0)).toEqual({ x: 0.5, y: 0.5 });
    expect(project(0, 180).x).toBe(1);
    expect(project(47, 8).y).toBeLessThan(project(-33, 8).y);
    expect(project(90, 0).y).toBeCloseTo(0, 3);
    expect(project(-90, 0).y).toBeCloseTo(1, 3);
  });

  test("shows every place with room around it, however many or few there are", () => {
    for (const places of [[place(47.6, 7.6), place(38.7, -9.1), place(-41.3, 174.8), place(64.1, -21.9)], [place(47.6, 7.6), place(47.4, 8.5)], [place(-90, 0), place(85, 179)]]) {
      const view = fit(places, size);
      for (const { x, y } of places) {
        expect(Math.abs(x - view.x) * view.scale).toBeLessThanOrEqual(size.width / 2);
        expect(Math.abs(y - view.y) * view.scale).toBeLessThanOrEqual(size.height / 2);
      }
    }
    // One place alone is shown in its part of the world, and none at all as the whole world.
    expect(fit([place(47.6, 7.6)], size).scale).toBe(6000);
    expect(fit([], size).scale).toBeLessThanOrEqual(size.width);
  });

  test("starts with room for the buttons and for the names of places", () => {
    const europe = [place(47.56, 7.59), place(38.72, -9.14), place(59.91, 10.75)];
    for (const [size, left, top] of [[{ width: 760, height: 420 }, 60, 40], [{ width: 284, height: 308 }, 20, 60]] as const) {
      const view = fit(europe, size);
      for (const { x, y } of europe) {
        const [across, down] = [(x - view.x) * view.scale + size.width / 2, (y - view.y) * view.scale + size.height / 2];
        expect(across).toBeGreaterThan(left);
        expect(across).toBeLessThan(size.width - 80);
        expect(down).toBeGreaterThan(top);
        expect(down).toBeLessThan(size.height - 40);
      }
    }
  });

  test("goes no closer than the outline is worth, and says when it is there", () => {
    const start = fit([place(47.6, 7.6)], size);
    let view = start;
    for (let i = 0; i < 40; i++) view = zoomed(view, 1.5, size);
    expect(isNearest(view)).toBe(true);
    expect(isNearest(start)).toBe(false);
    for (let i = 0; i < 40; i++) view = zoomed(view, 1 / 1.5, size);
    expect(view.scale).toBeCloseTo(within({ ...view, scale: 0 }, size).scale);
    expect(within({ x: 7, y: -7, scale: 1000 }, size)).toEqual({ x: 1, y: 0.06, scale: 1000 });
  });

  test("keeps what is under the pointer where it is while zooming", () => {
    const view = { x: 0.52, y: 0.35, scale: 3000 }, [dx, dy] = [120, -60];
    const next = zoomed(view, 1.4, size, dx, dy);
    expect(next.x + dx / next.scale).toBeCloseTo(view.x + dx / view.scale, 10);
    expect(next.y + dy / next.scale).toBeCloseTo(view.y + dy / view.scale, 10);
  });

  test("measures distances where they are", () => {
    const [equator, north] = [project(0, 0), project(60, 0)].map(({ x, y }) => yardstick({ x, y, scale: 4000 }));
    expect(equator).toEqual({ kilometres: 1000, pixels: expect.closeTo(99.8, 1) });
    expect(north.kilometres).toBe(500);
    expect(yardstick({ x: 0, y: 0.5, scale: 45_000 })).toMatchObject({ kilometres: 100 });
  });
});

describe("marks", () => {
  const cities = [place(47.56, 7.59, 12), place(47.38, 8.54, 6), place(46.2, 6.14, 5), place(35.01, 135.77, 2)];

  test("stand for places that would cover each other, and lose none", () => {
    const [near, far] = [gather(cities, 20_000), gather(cities, 700)];
    expect(near.map(({ count }) => count)).toEqual([12, 6, 5, 2]);
    expect(far.map(({ count, places }) => [count, places.length])).toEqual([[23, 3], [2, 1]]);
    expect(far[0]).toMatchObject(project(47.56, 7.59));
  });

  test("are far enough apart to be hit, and grow with what they stand for", () => {
    const many = Array.from({ length: 2000 }, (_, i) => place((i * 37 % 1400) / 10 - 70, (i * 91 % 3600) / 10 - 180));
    for (const scale of [760, 5000]) {
      const marks = gather(many, scale);
      expect(marks.reduce((sum, { count }) => sum + count, 0)).toBe(2000);
      expect(marks.every((a, i) => marks.slice(i + 1).every(b => Math.hypot(a.x - b.x, a.y - b.y) * scale >= 40))).toBe(true);
    }
    expect([1, 10, 100, 1000, 1e6].map(markSize)).toEqual([28, 34, 40, 46, 46]);
  });

  test("have names only where these cover nothing", () => {
    const names = ["Basel", "Zürich", "Geneva", "Kyoto"], sides = (scale: number) => placeNames(cities.map((city, i) => ({ ...city, name: names[i] })), scale);
    expect(sides(40_000)).toEqual(["right", "right", "right", "right"]);
    // Zürich is just to the right of Basel here.
    expect(sides(16_000)[0]).not.toBe("right");
    // At the edge of the view a name goes to the side where it can be read as a whole.
    const kyoto = cities[3].x * 16_000;
    expect(placeNames([{ ...cities[3], name: "Kyoto" }], 16_000, [kyoto - 700, kyoto + 30])).toEqual(["left"]);
    const crowd = Array.from({ length: 40 }, (_, i) => ({ x: 0.5 + i * 0.01, y: 0.5, count: 1, name: "A rather long name" }));
    expect(placeNames(crowd, 4000).filter(Boolean).length).toBeLessThan(40);
  });
});

test("the outline holds the world, and draws only what can be seen", () => {
  const outline = readOutline(readFileSync("web/world.txt", "utf8"));
  expect(outline.land.length).toBeGreaterThan(1400);
  expect(outline.borders.length).toBeGreaterThan(300);
  for (const { points, box } of [...outline.land, ...outline.borders]) {
    expect(points.every(one => one >= 0 && one <= 1)).toBe(true);
    expect(box[2]).toBeGreaterThanOrEqual(box[0]);
  }
  // No coast runs across the whole map. Only Antarctica does, along the bottom edge.
  const across = outline.land.flatMap(({ points }) => Array.from(points).flatMap((x, i) => i % 2 || i < 2 || Math.abs(x - points[i - 2]) < 0.5 ? [] : [points[i + 1]]));
  expect(across).toEqual([expect.closeTo(1, 3)]);
  const calls = { moveTo: 0, lineTo: 0 };
  const context = new Proxy({}, { get: (_, name: string) => () => { if (name in calls) calls[name as "lineTo"]++; }, set: () => true }) as CanvasRenderingContext2D;
  const lines = (scale: number, x: number, y: number) => { calls.lineTo = 0; draw(context, outline, { x, y, scale }, size, { land: "", coast: "", border: "" }); return calls.lineTo; };
  const world = lines(700, 0.5, 0.4), alps = lines(20_000, project(47, 8).x, project(47, 8).y), ocean = lines(20_000, project(-45, -130).x, project(-45, -130).y);
  expect(world).toBeGreaterThan(1000);
  expect(world).toBeLessThan(30_000);
  expect(alps).toBeGreaterThan(100);
  // The Americas reach around this patch of the Pacific, but none of their coast is in view.
  expect(ocean).toBeLessThan(20);
});
