import { describe, expect, test } from "bun:test";
import { draw, type Part } from "./drawing";
import type { Drawing, Line, Point, Size } from "./layers";

const ROOM = { width: 860, height: 600 };
const kind = (from: string, to: string): Line => ({ id: `${from} is ${to}`, from, to });
const link = (name: string, from: string, to: string): Line => ({ id: `${name} ${from} ${to}`, from, to, name: { width: name.length * 7 + 10, height: 22 } });
const names = (prefix: string, count: number) => Array.from({ length: count }, (_, i) => prefix + i);
const boxesOf = (ids: string[]) => new Map(ids.map((id, i): [string, Size] => [id, { width: 80 + (i * 37) % 70, height: i % 5 ? 36 : 51 }]));

interface Place extends Point, Size { what: string }
const touch = (a: Place, b: Place) => Math.abs(a.x - b.x) < (a.width + b.width) / 2 - 0.5 && Math.abs(a.y - b.y) < (a.height + b.height) / 2 - 0.5;
/** Points along a line, from the commands of its path. */
function along(path: string): Point[] {
  const points: Point[] = [];
  for (const [, command, numbers] of path.matchAll(/([MLCQ])([^MLCQ]+)/g)) {
    const values = numbers.trim().split(/\s+/).map(Number), stops = values.flatMap((x, i) => i % 2 ? [] : [{ x, y: values[i + 1] }]);
    const from = points.at(-1)!, last = stops.at(-1)!;
    for (let t = 0.05; command !== "M" && t < 1; t += 0.05) {
      const all = [from, ...stops], weights = { L: [1 - t, t], Q: [(1 - t) ** 2, 2 * t * (1 - t), t * t], C: [(1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t * t * (1 - t), t ** 3] }[command as "L" | "Q" | "C"];
      points.push({ x: all.reduce((sum, { x }, i) => sum + x * weights[i], 0), y: all.reduce((sum, { y }, i) => sum + y * weights[i], 0) });
    }
    points.push(last);
  }
  return points;
}

/** Everything that would make a drawing hard to read. */
function faults(drawing: Drawing, parts: Part[], boxes: Map<string, Size>, lines: Line[]): string[] {
  const placed = [...boxes].map(([what, size]): Place => ({ what, ...size, ...drawing.boxes.get(what)! }));
  const named = lines.filter(({ name }) => name).map(({ id, name }): Place => ({ what: id, ...name!, ...drawing.lines.get(id)!.name! }));
  const all = [...placed, ...named], found: string[] = [];
  all.forEach((a, i) => all.slice(0, i).forEach(b => { if (touch(a, b)) found.push(`${a.what} lies on ${b.what}`); }));
  for (const { id, from, to } of lines) {
    const points = along(drawing.lines.get(id)!.path);
    for (const place of all) if (place.what !== from && place.what !== to && place.what !== id && points.some(point => touch(place, { ...point, what: "", width: 0, height: 0 }))) found.push(`${id} runs through ${place.what}`);
  }
  for (const { what, x, y, width, height } of all) if (x - width / 2 < -0.5 || y - height / 2 < -0.5 || x + width / 2 > drawing.width + 0.5 || y + height / 2 > drawing.height + 0.5) found.push(`${what} is outside`);
  drawing.frames.forEach((frame, i) => {
    const middle = { ...frame, x: frame.x + frame.width / 2, y: frame.y + frame.height / 2, what: frame.title }, own = parts.find(({ title }) => title === frame.title)!.boxes;
    for (const place of placed) if (touch(middle, place) !== own.includes(place.what)) found.push(`${place.what} and the frame ${frame.title}`);
    for (const other of drawing.frames.slice(0, i)) if (touch(middle, { ...other, x: other.x + other.width / 2, y: other.y + other.height / 2, what: "" })) found.push(`frames ${frame.title} and ${other.title}`);
  });
  return found;
}

/** An invented ontology that is different for each seed, and the same for the same one. */
function invent(seed: number, count: number, frames = 1) {
  let state = seed + 1;
  const pick = (most: number) => { state = (state * 48271) % 2147483647; return state % most; };
  const ids = names("c", count), parts = Array.from({ length: frames }, (_, i): Part => ({ ...(frames > 1 ? { title: `Source ${i + 1}` } : {}), boxes: ids.filter((_, j) => j % frames === i) }));
  const lines = new Map<string, Line>();
  const add = (line: Line) => lines.set(line.id, line);
  parts.forEach(({ boxes }) => boxes.forEach((id, i) => { for (let n = pick(3); i && n > 0; n--) add(kind(id, boxes[pick(i)])); }));
  for (let i = 0; i < count; i++) if (pick(5) < 3) add(link("abcdefghijkl".slice(pick(10)), ids[pick(count)], ids[pick(count)]));
  return { parts, boxes: boxesOf(ids), lines: [...lines.values()] };
}

describe("the drawing of an ontology", () => {
  test("lets nothing lie on anything else, and keeps lines clear of boxes and names", () => {
    for (let seed = 0; seed < 40; seed++) {
      const { parts, boxes, lines } = invent(seed, 3 + seed % 23, 1 + seed % 3);
      expect({ seed, faults: faults(draw(parts, boxes, lines, ROOM), parts, boxes, lines) }).toEqual({ seed, faults: [] });
    }
  });

  test("puts broader classes above narrower ones, also when links point the other way", () => {
    const ids = ["cell", "blood", "stem", "t", "helper"], boxes = boxesOf(ids);
    const lines = [kind("blood", "cell"), kind("stem", "cell"), kind("t", "blood"), kind("helper", "t"), link("becomes", "stem", "blood"), link("came from", "helper", "stem"), link("is part of", "helper", "cell")];
    const at = draw([{ boxes: ids }], boxes, lines, ROOM).boxes;
    for (const { from, to, name } of lines) if (!name) expect(at.get(to)!.y).toBeLessThan(at.get(from)!.y);
  });

  test("points each line at its end", () => {
    const boxes = boxesOf(["a", "b", "c"]), lines = [link("knows", "a", "b"), link("back", "b", "a"), kind("c", "a"), link("itself", "a", "a")];
    const { boxes: at, lines: routes } = draw([{ boxes: ["a", "b", "c"] }], boxes, lines, ROOM);
    for (const { id, to } of lines) {
      const { tip } = routes.get(id)!, { x, y } = at.get(to)!, { width, height } = boxes.get(to)!;
      expect(Math.max(Math.abs(tip.x - x) - width / 2, Math.abs(tip.y - y) - height / 2)).toBeCloseTo(0);
    }
  });

  test("survives classes that are kinds of each other", () => {
    const ids = ["a", "b", "c"], boxes = boxesOf(ids), lines = [kind("a", "b"), kind("b", "c"), kind("c", "a")];
    expect(faults(draw([{ boxes: ids }], boxes, lines, ROOM), [], boxes, lines)).toEqual([]);
  });

  test("puts what isn't linked side by side in the shape of the room", () => {
    const ids = names("c", 24), boxes = boxesOf(ids);
    const wide = draw([{ boxes: ids }], boxes, [], { width: 1200, height: 400 }), tall = draw([{ boxes: ids }], boxes, [], { width: 300, height: 700 });
    expect(wide.width / wide.height).toBeGreaterThan(1.8);
    expect(tall.width / tall.height).toBeLessThan(0.8);
  });

  test("shows a class with 40 kinds large enough to read", () => {
    const kinds = names("k", 40), boxes = boxesOf(["top", ...kinds]), lines = kinds.map(id => kind(id, "top"));
    const drawing = draw([{ boxes: ["top", ...kinds] }], boxes, lines, ROOM);
    expect(Math.min(ROOM.width / drawing.width, ROOM.height / drawing.height)).toBeGreaterThan(0.6);
    expect(faults(drawing, [], boxes, lines)).toEqual([]);
  });

  test("gives each source a frame with its name, and leaves out the frame when there is only one", () => {
    const boxes = boxesOf(["a", "b", "c", "d"]), lines = [link("uses", "a", "b"), link("uses", "c", "d")];
    expect(draw([{ boxes: ["a", "b", "c", "d"] }], boxes, lines, ROOM).frames).toEqual([]);
    const parts = [{ title: "Lab", boxes: ["a", "b"] }, { title: "Textbook", boxes: ["c", "d"] }];
    for (const more of [[], [link("the same as", "b", "c")]]) {
      const drawing = draw(parts, boxes, [...lines, ...more], ROOM);
      expect(drawing.frames.map(({ title }) => title)).toEqual(["Lab", "Textbook"]);
      expect(faults(drawing, parts, boxes, [...lines, ...more])).toEqual([]);
    }
  });

  test("is the same every time, and quick for 100 classes", () => {
    const { parts, boxes, lines } = invent(7, 100);
    const start = performance.now(), one = draw(parts, boxes, lines, ROOM);
    expect(performance.now() - start).toBeLessThan(3000);
    expect(draw(parts, boxes, lines, ROOM)).toEqual(one);
    expect(faults(one, parts, boxes, lines)).toEqual([]);
  });
});
