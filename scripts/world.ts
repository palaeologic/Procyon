/**
 * Makes web/world.txt, the outline behind the map: land, and thin lines between countries.
 *
 *   bun scripts/world.ts
 *
 * The data is Natural Earth's 1:50 million set, which is in the public domain, as World Atlas
 * packs it (ISC). Nothing else in Procyon ever downloads it, and the app loads only the result.
 */
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";

const SOURCE = "https://registry.npmjs.org/world-atlas/-/world-atlas-2.0.2.tgz";
const SHA512 = "IXfV0qwlKXpckz1FhwXVwKRjiIhOnWttOskm5CtxMsjgE/MXAYRHWJqgXOpM8IkcPBoXnyTU5lFHcYa5ChG0LQ==";
/** Degrees. One step of the numbers written, and how far a line may move when points are left out: about 1 and 1.5 kilometres. */
const UNIT = 0.01, TOLERANCE = 0.015;

type Point = [longitude: number, latitude: number];
interface Shape { type: string; arcs?: number[][] | number[][][]; geometries?: Shape[] }
interface World { arcs: Point[][]; transform: { scale: Point; translate: Point }; objects: { countries: Shape; land: Shape } }

/** One file out of a tar archive, which is a row of 512-byte blocks: a heading, then the content. */
function unpack(archive: Uint8Array, name: string): string {
  const text = (from: number, length: number) => new TextDecoder().decode(archive.subarray(from, from + length)).replace(/\0.*$/s, "");
  for (let at = 0; at < archive.length;) {
    const size = parseInt(text(at + 124, 12), 8) || 0;
    if (text(at, 100) === name) return text(at + 512, size);
    at += 512 + Math.ceil(size / 512) * 512;
  }
  throw new Error(`${name} isn't in the archive`);
}

/** Leaves out points that hardly change the line between two others (Douglas and Peucker). */
function simplify(line: Point[]): Point[] {
  const keep = new Set([0, line.length - 1]);
  for (const stack = [[0, line.length - 1]]; stack.length;) {
    const [from, to] = stack.pop()!;
    const [[ax, ay], [bx, by]] = [line[from], line[to]];
    // A degree of longitude gets shorter towards the poles.
    const narrow = Math.cos(ay * Math.PI / 180), [dx, dy] = [(bx - ax) * narrow, by - ay], length = dx * dx + dy * dy;
    let farthest = -1, most = TOLERANCE;
    for (let i = from + 1; i < to; i++) {
      const [px, py] = [(line[i][0] - ax) * narrow, line[i][1] - ay];
      const along = length ? Math.min(Math.max((px * dx + py * dy) / length, 0), 1) : 0, away = Math.hypot(px - along * dx, py - along * dy);
      if (away > most) [farthest, most] = [i, away];
    }
    if (farthest < 0) continue;
    keep.add(farthest);
    stack.push([from, farthest], [farthest, to]);
  }
  return line.filter((_, i) => keep.has(i));
}

/** The part of a ring that lies west or east of the 180th meridian. */
function half(ring: Point[], west: boolean): Point[] {
  const inside = ([x]: Point) => west ? x <= 180 : x >= 180;
  return ring.flatMap((to, i) => {
    const from = ring.at(i - 1)!;
    const crossing: Point[] = inside(from) === inside(to) ? [] : [[180, from[1] + (to[1] - from[1]) * (180 - from[0]) / (to[0] - from[0])]];
    return inside(to) ? [...crossing, to] : crossing;
  });
}

/** Cuts land that goes on around the back of the globe, because the map ends there. */
function flatten(ring: Point[]): Point[][] {
  let turn = 0;
  let whole = ring.map(([x, y], i): Point => {
    const step = i ? x - ring[i - 1][0] : 0;
    turn += step > 180 ? -360 : step < -180 ? 360 : 0;
    return [x + turn, y];
  });
  // A full turn runs around a pole, and only Antarctica does. On the map it reaches down to the edge.
  if (turn) whole.push([whole.at(-1)![0], -90], [whole[0][0], -90], whole[0]);
  if (whole.some(([x]) => x < -180)) whole = whole.map(([x, y]) => [x + 360, y]);
  if (!whole.some(([x]) => x > 180)) return [whole];
  return [half(whole, true), half(whole, false).map(([x, y]): Point => [x - 360, y])].map(part => [...part, part[0]]);
}

/** Whole numbers of hundredths of a degree, each as the difference from the one before. A minus sign also separates them. */
function write(line: Point[]): string {
  let text = "", last = [0, 0];
  for (const point of line) {
    const next = point.map(degrees => Math.round(degrees / UNIT)), step = next.map((value, i) => value - last[i]);
    if (text && !step[0] && !step[1]) continue;
    for (const value of step) text += value < 0 || !text ? value : " " + value;
    last = next;
  }
  return text;
}

const archive = new Uint8Array(await (await fetch(SOURCE)).arrayBuffer());
if (createHash("sha512").update(archive).digest("base64") !== SHA512) throw new Error("The download isn't the version this script was written for");
const { arcs, transform: { scale, translate }, objects } = JSON.parse(unpack(Bun.gunzipSync(archive), "package/countries-50m.json")) as World;

// TopoJSON shares each line between the countries on both sides. A negative number means the line backwards.
const lines = arcs.map(arc => {
  const at = [0, 0];
  return simplify(arc.map(step => step.map((value, i) => (at[i] += value) * scale[i] + translate[i]) as Point));
});
const rings = ({ type, arcs = [], geometries = [] }: Shape): number[][] =>
  type === "Polygon" ? arcs as number[][] : type === "MultiPolygon" ? (arcs as number[][][]).flat() : geometries.flatMap(rings);
const own = (arc: number) => arc < 0 ? ~arc : arc;
const coast = new Set(rings(objects.land).flat().map(own));
const land = rings(objects.land).map(ring => ring.flatMap((arc, i) => (arc < 0 ? lines[~arc].toReversed() : lines[arc]).slice(i ? 1 : 0)))
  // Fewer than four points, the first and last being the same, have no inside.
  .filter(ring => ring.length > 3).flatMap(flatten);
const borders = [...new Set(rings(objects.countries).flat().map(own))].filter(arc => !coast.has(arc)).sort((a, b) => a - b);
writeFileSync("web/world.txt", [
  "# Land, then after an empty line the lines between countries, for orientation only. Natural Earth 1:50m, public domain. Made by scripts/world.ts.",
  ...land.map(write), "", ...borders.map(arc => write(lines[arc])), "",
].join("\n"));
console.log(`web/world.txt: ${land.length} pieces of land and ${borders.length} lines between countries`);
