/** The geometry of the map. Nothing here knows what a record is, and nothing touches the page but `draw`. */

export interface Point { x: number; y: number }
/** What the map shows: the point in its middle, and how many pixels wide the whole world would be. */
export interface View extends Point { scale: number }
export interface Size { width: number; height: number }

/** The outline is good to about a kilometre and a half. At this scale one pixel is about that much, so closer would only show corners. */
const NEAREST = 45_000;
/** Close enough to see which part of the world a single place is in. */
const COMFORTABLE = 6_000;

/**
 * A place on a square that holds the world and is 1 wide. Mercator's projection keeps every shape
 * right however close someone looks. The poles would be infinitely far away, so what lies beyond
 * 85 degrees is drawn at the edge.
 */
export function project(latitude: number, longitude: number): Point {
  const angle = Math.min(Math.max(latitude, -85.05), 85.05) * Math.PI / 180;
  return { x: longitude / 360 + 0.5, y: 0.5 - Math.log(Math.tan(Math.PI / 4 + angle / 2)) / (2 * Math.PI) };
}
const latitudeOf = (y: number) => (2 * Math.atan(Math.exp((0.5 - y) * 2 * Math.PI)) - Math.PI / 2) * 180 / Math.PI;

/** Keeps the map between the whole world and as close as it goes, with something of the world in the middle. */
export function within({ x, y, scale }: View, { width, height }: Size): View {
  const least = Math.max(Math.min(width, height), 160);
  const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);
  return { x: clamp(x, 0, 1), y: clamp(y, 0.06, 0.9), scale: clamp(scale, least, NEAREST) };
}
export const isNearest = ({ scale }: View) => scale >= NEAREST;

/** Pixels to leave free: for the buttons, which lie along the top of a narrow map, and for a name to the right of its mark. */
const roomIn = ({ width }: Size) => width > 600 ? { left: 68, right: 96, top: 44, bottom: 44 } : { left: 24, right: 88, top: 68, bottom: 44 };

/** Shows all the points with some room around them, but never closer than helps. */
export function fit(points: Point[], size: Size, closest = COMFORTABLE): View {
  const range = (values: number[]) => values.reduce(([low, high], value) => [Math.min(low, value), Math.max(high, value)], [Infinity, -Infinity]);
  const [across, down] = points.length ? [range(points.map(({ x }) => x)), range(points.map(({ y }) => y))] : [[0, 1], [0.12, 0.7]];
  const { left, right, top, bottom } = roomIn(size), span = ([low, high]: number[]) => high - low || 1e-9;
  const { scale } = within({ x: 0, y: 0, scale: Math.min((size.width - left - right) / span(across), (size.height - top - bottom) / span(down), closest) }, size);
  /** The middle of the view. Where there is less room than wanted, both sides give up a part of it. */
  const middle = (points: number[], space: number, before: number, after: number) => {
    const free = space - span(points) * scale, wanted = before + after;
    const margin = free > wanted ? before + (free - wanted) / 2 : free > 0 ? free * before / wanted : free / 2;
    return points[0] + (space / 2 - margin) / scale;
  };
  return within({ x: middle(across, size.width, left, right), y: middle(down, size.height, top, bottom), scale }, size);
}

/** Zooms while the point under the pointer, given in pixels from the middle of the map, stays where it is. */
export function zoomed({ x, y, scale }: View, factor: number, size: Size, dx = 0, dy = 0): View {
  const next = within({ x, y, scale: scale * factor }, size).scale;
  return within({ x: x + dx / scale - dx / next, y: y + dy / scale - dy / next, scale: next }, size);
}

/** Places closer together than this many pixels share one mark. */
const APART = 40;
export interface Cluster<T> extends Point { places: T[]; count: number }

/** Puts places that would cover each other under one mark, where the first of them is. It doesn't depend on what is in view, so moving the map changes no mark. */
export function gather<T extends Point & { count: number }>(places: T[], scale: number): Cluster<T>[] {
  const clusters: Cluster<T>[] = [], cells = new Map<string, Cluster<T>[]>();
  for (const place of places) {
    const [column, row] = [Math.floor(place.x * scale / APART), Math.floor(place.y * scale / APART)];
    let nearest: Cluster<T> | undefined, least = APART;
    for (const dx of [-1, 0, 1]) for (const dy of [-1, 0, 1]) for (const other of cells.get(`${column + dx} ${row + dy}`) ?? []) {
      const distance = Math.hypot(other.x - place.x, other.y - place.y) * scale;
      if (distance < least) [nearest, least] = [other, distance];
    }
    if (nearest) {
      nearest.places.push(place);
      nearest.count += place.count;
      continue;
    }
    const cluster = { x: place.x, y: place.y, places: [place], count: place.count }, cell = `${column} ${row}`;
    clusters.push(cluster);
    cells.set(cell, [...cells.get(cell) ?? [], cluster]);
  }
  return clusters;
}

/** Bigger for more records, but far from in proportion, or one place would cover a country. */
export const markSize = (count: number) => Math.round(Math.min(28 + 6 * Math.log10(count), 46));

export type Side = "right" | "left" | "below";
/** On which side of its mark each name fits without covering another mark or name, and within the view if it can. Undefined where there is no room. */
export function placeNames(marks: (Point & { count: number; name: string })[], scale: number, [from, to] = [-Infinity, Infinity]): (Side | undefined)[] {
  type Box = [left: number, top: number, right: number, bottom: number];
  const taken: Box[] = marks.map(({ x, y, count }) => {
    const half = markSize(count) / 2;
    return [x * scale - half, y * scale - half, x * scale + half, y * scale + half];
  });
  const free = ([left, top, right, bottom]: Box, self: number) => taken.every(([l, t, r, b], i) => i === self || right < l || left > r || bottom < t || top > b);
  return marks.map(({ x, y, count, name }, i) => {
    // Beyond a few hundred marks nobody reads names, and comparing them all would take long.
    if (i >= 300) return undefined;
    const [px, py, half, width] = [x * scale, y * scale, markSize(count) / 2, name.length * 7 + 8];
    const boxes: [Side, Box][] = [["right", [px + half, py - 9, px + half + width, py + 9]], ["left", [px - half - width, py - 9, px - half, py + 9]], ["below", [px - width / 2, py + half, px + width / 2, py + half + 19]]];
    const fitting = boxes.filter(([, box]) => free(box, i)), [side, box] = fitting.find(([, [left, , right]]) => left >= from && right <= to) ?? fitting[0] ?? [];
    if (box) taken.push(box);
    return side;
  });
}

/** A round distance that is at most this many pixels long, in kilometres, at the middle of the map. */
export function yardstick({ y, scale }: View, most = 140): { kilometres: number; pixels: number } {
  const each = 40_075 * Math.cos(latitudeOf(y) * Math.PI / 180) / scale, power = 10 ** Math.floor(Math.log10(each * most));
  const kilometres = [5, 2, 1].map(one => one * power).find(one => one <= each * most) ?? power;
  return { kilometres, pixels: kilometres / each };
}

interface Line { points: Float32Array; box: [left: number, top: number, right: number, bottom: number] }
export interface Outline { land: Line[]; borders: Line[] }

/** Reads web/world.txt: hundredths of a degree, each as the difference from the one before. */
export function readOutline(text: string): Outline {
  const [land, borders] = text.split("\n\n").map(part => part.split("\n").filter(line => line && !line.startsWith("#")).map((line): Line => {
    const steps = line.match(/-?\d+/g)!, points = new Float32Array(steps.length), box: Line["box"] = [1, 1, 0, 0];
    let [longitude, latitude] = [0, 0];
    for (let i = 0; i < steps.length; i += 2) {
      const { x, y } = project((latitude += Number(steps[i + 1])) / 100, (longitude += Number(steps[i])) / 100);
      points.set([x, y], i);
      box.splice(0, 4, Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x), Math.max(box[3], y));
    }
    return { points, box };
  }));
  return { land, borders };
}

/** Draws the part of the world that is in view, and skips every detail too small to see. */
export function draw(context: CanvasRenderingContext2D, { land, borders }: Outline, { x, y, scale }: View, { width, height }: Size, colors: Record<"land" | "coast" | "border", string>) {
  const [left, top] = [x * scale - width / 2, y * scale - height / 2];
  const trace = ({ points, box }: Line, edges: boolean) => {
    if (box[2] * scale < left || box[0] * scale > left + width || box[3] * scale < top || box[1] * scale > top + height) return;
    if ((box[2] - box[0]) * scale < 1 && (box[3] - box[1]) * scale < 1) return;
    // The last point drawn, and on which sides of the view it lies: 1 left, 2 right, 4 above, 8 below.
    let [px, py, side] = [Infinity, Infinity, 0], skipped: Point | undefined;
    const go = (to: Point, how: "moveTo" | "lineTo") => {
      context[how](to.x, to.y);
      [px, py, side] = [to.x, to.y, sidesOf(to)];
    };
    const sidesOf = ({ x, y }: Point) => (x < 0 ? 1 : x > width ? 2 : 0) | (y < 0 ? 4 : y > height ? 8 : 0);
    for (let i = 0; i < points.length; i += 2) {
      const at = { x: points[i] * scale - left, y: points[i + 1] * scale - top }, last = i === points.length - 2;
      // Land that goes on around the back of the globe is cut at the edge of the map. That cut is no coast.
      if (i === 0 || !edges && [0, 1].some(axis => [i, i - 2].every(j => points[j + axis] > 0.9999) || [i, i - 2].every(j => points[j + axis] < 1e-4))) {
        go(at, "moveTo");
        skipped = undefined;
        continue;
      }
      if (!last && Math.abs(at.x - px) + Math.abs(at.y - py) < 1) continue;
      // While the line stays beyond one side of the view, only where it comes back matters.
      if (!last && side & sidesOf(at)) { skipped = at; continue; }
      if (skipped) go(skipped, "lineTo");
      skipped = undefined;
      go(at, "lineTo");
    }
  };
  context.clearRect(0, 0, width, height);
  context.lineJoin = "round";
  context.beginPath();
  for (const line of land) trace(line, true);
  context.fillStyle = colors.land;
  context.fill("evenodd");
  for (const [lines, color, thick] of [[borders, colors.border, 0.8], [land, colors.coast, 1]] as const) {
    context.beginPath();
    for (const line of lines) trace(line, false);
    context.strokeStyle = color;
    context.lineWidth = thick;
    context.stroke();
  }
}
