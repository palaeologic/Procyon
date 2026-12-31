/** Where things go on the canvas. Pure geometry: nothing here knows what an item means. */
import type { Layout } from "../contract/session";

export interface Position { x: number; y: number }
export type Positions = ReadonlyMap<string, Position>;
/** Two items with a link between them. */
export type Pair = readonly [string, string];

/** Size of an item, and the least space between two of them. */
export const ITEM = { width: 116, height: 44 };
const ROOM = { x: ITEM.width + 12, y: ITEM.height + 12 };

/** Half the width and half the height of a ring around an item. */
interface Size { x: number; y: number }
/** A phone has room for two items side by side at a readable size. */
export const isNarrow = () => globalThis.innerWidth < 600;
/** Leaves room between a few neighbours for later ones, and grows to where it holds a whole page at a readable size. */
const page = (number: number): Size => isNarrow() ? { x: 156 + 31 * number, y: 156 + 29 * number } : { x: 226 + 17 * number, y: 186 + 23 * number };
/** Around a full page, each ring lies as close to the last one as items can. */
const crowd = (number: number): Size => ({ x: page(5).x + ROOM.x * number, y: page(5).y + ROOM.y * number });

/** Whether a straight line between two places runs under an item at a third. */
function crosses(from: Position, to: Position, item: Position): boolean {
  let [start, end] = [0, 1];
  for (const [a, b, at, half] of [[from.x, to.x, item.x, ITEM.width / 2 + 3], [from.y, to.y, item.y, ITEM.height / 2 + 3]]) {
    if (a === b) { if (Math.abs(at - a) >= half) return false; continue; }
    const ends = [(at - half - a) / (b - a), (at + half - a) / (b - a)];
    [start, end] = [Math.max(start, Math.min(...ends)), Math.min(end, Math.max(...ends))];
  }
  return start < end;
}
/** With more items than this, nobody follows a single link by eye any more. */
const FEW = 100;

/** Remembers which places are taken, in cells the size of an item, and the links between them. */
class Board {
  private readonly cells = new Map<number, Position[]>();
  readonly items: Position[] = [];
  private readonly links: [Position, Position][] = [];

  constructor(taken: Iterable<Position>) {
    for (const position of taken) this.take(position);
  }

  take(position: Position) {
    const key = cell(position.x, position.y), known = this.cells.get(key);
    if (known) known.push(position);
    else this.cells.set(key, [position]);
    this.items.push(position);
  }

  join(a: Position, b: Position) {
    this.links.push([a, b]);
  }

  free({ x, y }: Position) {
    for (const dx of [-1, 0, 1]) {
      for (const dy of [-1, 0, 1]) {
        const near = this.cells.get(cell(x + dx * ROOM.x, y + dy * ROOM.y));
        if (near?.some(other => Math.abs(other.x - x) < ROOM.x - 3 && Math.abs(other.y - y) < ROOM.y - 3)) return false;
      }
    }
    return true;
  }

  /** Whether an item could be here without lying on a link. That would look like two links. */
  open(position: Position) {
    return this.items.length > FEW || !this.links.some(link => crosses(...link, position));
  }

  /** Whether it could be linked from an item, too, without that link running under another one. */
  clear(from: Position, to: Position) {
    return this.items.length > FEW || this.open(to) && !this.items.some(item => item !== from && crosses(from, to, item));
  }
}
const cell = (x: number, y: number) => Math.round(x / ROOM.x) * 1_000_003 + Math.round(y / ROOM.y);

interface Place { angle: number; position: Position }

/** Points on the outline of a ring, clockwise from the top. It has rounded corners like a frame, which hold more than a circle. */
const POINTS = 1440;
const outline = remember((size: Size) => Array.from({ length: POINTS }, (_, i): Place => {
  const angle = (2 * Math.PI * i) / POINTS, [x, y] = [Math.sin(angle), -Math.cos(angle)], reach = (x ** 4 + y ** 4) ** -0.25;
  return { angle, position: { x: size.x * reach * x, y: size.y * reach * y } };
}));

const apart = (a: Position, b: Position, room = 1) => Math.abs(a.x - b.x) >= ROOM.x * room || Math.abs(a.y - b.y) >= ROOM.y * room;

/** Goes once round an outline and leaves `room` from each item to the next, in times the least space. `count` items, or as many as fit. */
function walk(points: Place[], from: number, room: number, count: number): number[] | undefined {
  const steps = [from];
  while (true) {
    const { position } = points[steps.at(-1)! % POINTS];
    let next = steps.at(-1)! + 1;
    while (next <= from + POINTS && !apart(position, points[next % POINTS].position, room)) next++;
    // Round the corner and back at the first one.
    if (next > from + POINTS) return count === Infinity ? steps.slice(0, -1) : undefined;
    if (steps.length === count) return steps;
    steps.push(next);
  }
}

/**
 * Evenly filled places on one ring, clockwise from near the top. Items are wider than tall, so
 * they need more of the ring at its top and bottom than at its sides. `shift` turns the whole
 * ring by a part of the space between two places.
 */
const ring = remember((size: Size, count: number, shift: number): Place[] => {
  const points = outline(size), most = walk(points, 0, 1, Infinity)!.length;
  if (count > most) return walk(points, Math.round(shift * POINTS / most), 1, Infinity)!.map(step => points[step % POINTS]);
  // A few look best with the same angle between them.
  const even = Array.from({ length: count }, (_, i) => points[Math.round((i + shift) * POINTS / count) % POINTS]);
  if (even.every((place, i) => count === 1 || apart(place.position, even[(i + 1) % count].position))) return even;
  // More of them are as far from each other as they can be.
  let steps: number[] = [];
  for (let low = 1, high = 8, i = 0; i < 12; i++) {
    const room = i ? (low + high) / 2 : 1, found = walk(points, Math.round(shift * POINTS / count), room, count);
    if (found) [steps, low] = [found, room];
    else high = room;
  }
  return steps.map(step => points[step % POINTS]);
});
/** Every item surrounds itself with the same few rings, so each is worked out once. */
export function remember<A extends unknown[], R>(make: (...args: A) => R): (...args: A) => R {
  const known = new Map<string, R>();
  return (...args) => {
    const key = JSON.stringify(args);
    let result = known.get(key);
    if (result) return result;
    if (known.size > 2000) known.clear();
    known.set(key, result = make(...args));
    return result;
  };
}

/** Ways to turn a ring, the most different ones first. */
const SHIFTS = [0, 6, 3, 9, 1, 7, 4, 10, 2, 8, 5, 11].map(twelfth => twelfth / 12);
/** Rings on which newcomers may all take their places together, the smallest first, and more of them for single ones. */
const [TOGETHER, SINGLE] = [11, 22].map(length => Array.from({ length }, (_, i) => i));

/** The middle of each gap between other items, as seen from an item. A link that goes there runs under none of them. */
function gaps(center: Position, items: Position[]) {
  const angle = (x: number, y: number) => Math.atan2(x - center.x, center.y - y);
  const covered = items.filter(item => item !== center).map(({ x, y }) => {
    const middle = angle(x, y), corners = [-1, 1].flatMap(dx => [-1, 1].map(dy => angle(x + dx * (ITEM.width / 2 + 3), y + dy * (ITEM.height / 2 + 3)) - middle));
    const [from, to] = [Math.min, Math.max].map(end => middle + end(...corners.map(turn => Math.atan2(Math.sin(turn), Math.cos(turn)))));
    return from < 0 ? [from + 2 * Math.PI, to + 2 * Math.PI] : [from, to];
  }).sort(([a], [b]) => a - b);
  const found: { angle: number; width: number }[] = [];
  let end = Math.max(...covered.map(([, to]) => to)) - 2 * Math.PI;
  for (const [from, to] of covered) {
    if (from > end) found.push({ angle: (from + end) / 2, width: from - end });
    end = Math.max(end, to);
  }
  return found;
}

/** Gives newcomers free places around an item, on the side that faces `away` when there is one. */
function surround(center: Position, newcomers: string[], board: Board, away?: Position): [string, Position][] {
  const direction = away && (away.x || away.y) ? Math.atan2(away.x, -away.y) : undefined;
  const turn = (angle: number) => direction === undefined ? 0
    : Math.abs(Math.atan2(Math.sin(angle - direction), Math.cos(angle - direction)));
  const free = (size: Size, count: number, shift: number) => ring(size, count, shift)
    .map(({ angle, position: { x, y } }) => ({ angle, position: { x: center.x + x, y: center.y + y } }))
    .filter(({ angle, position }) => turn(angle) <= Math.PI * 0.45 && board.free(position));
  // Around the clock within one ring, so labels read in order.
  const start = direction === undefined ? 0 : direction - Math.PI;
  const order = (angle: number) => (angle - start + 4 * Math.PI) % (2 * Math.PI);
  const seat = (places: Place[]) => {
    for (const { position } of places) board.take(position);
    return places.sort((a, b) => order(a.angle) - order(b.angle));
  };
  const closest = (places: Place[], count: number) => places.sort((a, b) => turn(a.angle) - turn(b.angle)).slice(0, count);
  const { length } = newcomers;

  // All on one ring, where every link can be followed from end to end.
  for (const size of TOGETHER.map(page)) {
    for (const count of direction === undefined ? [length, Infinity] : [Infinity]) {
      for (const shift of SHIFTS) {
        const places = free(size, count, shift);
        if (places.length < length) continue;
        const clear = places.filter(({ position }) => board.clear(center, position));
        if (clear.length < length) continue;
        const found = seat(direction === undefined ? newcomers.map((_, i) => clear[Math.floor(i * clear.length / length)]) : closest(clear, length));
        return newcomers.map((id, i) => [id, found[i].position]);
      }
    }
  }
  // Or one after the other into the gaps between what is there already.
  const found: Place[] = [];
  while (found.length < length && board.items.length <= FEW) {
    let best: Place & { cost: number } | undefined;
    for (const { angle, width } of gaps(center, board.items)) {
      if (turn(angle) > Math.PI * 0.45) continue;
      const step = Math.round((angle + 2 * Math.PI) / (2 * Math.PI) * POINTS) % POINTS;
      for (const number of SINGLE) {
        const { x, y } = outline(page(number))[step].position, position = { x: center.x + x, y: center.y + y }, cost = number - width;
        if (best && best.cost <= cost) break;
        if (board.free(position) && board.clear(center, position)) best = { angle, position, cost };
      }
    }
    if (!best) break;
    found.push(best);
    board.take(best.position);
    board.join(center, best.position);
  }
  found.sort((a, b) => order(a.angle) - order(b.angle));
  // Too many for that: from the inside out, as close as they can be, but still on no link.
  for (let number = 0; found.length < length; number++) {
    const missing = length - found.length;
    // Spread them evenly if they all fit. If not, turn the ring to where most places are clear.
    let best: Place[] = [];
    for (const count of direction === undefined ? [missing, Infinity] : [Infinity]) {
      for (const [turns, shift] of SHIFTS.entries()) {
        // Nothing clear in four quarters means that the ring is full.
        if (best.length >= missing || turns === 4 && !best.length) break;
        const places = free(crowd(number), count, shift).filter(({ position }) => board.open(position));
        if (places.length > best.length) best = places;
      }
    }
    found.push(...seat(closest(best, missing)));
  }
  return newcomers.map((id, i) => [id, found[i].position]);
}

function neighbours(items: string[], pairs: Pair[]) {
  const near = new Map(items.map(id => [id, new Set<string>()]));
  for (const [a, b] of pairs) {
    near.get(a)?.add(b);
    near.get(b)?.add(a);
  }
  return near;
}

/** A longer chain than this is folded into rows. In one line it would be too small to read. */
const STRAIGHT = 4;
/** Room for the name of each link and its arrow. */
const FOLD = { x: 206, y: 86 };

/** The new items that follow each other from `first` on, up to where the chain ends or forks. */
function chainFrom(first: string, near: Map<string, Set<string>>, positions: Positions): string[] {
  const chain = [first], seen = new Set(chain);
  for (const id of chain) {
    const next = [...near.get(id)!].filter(other => near.has(other) && !positions.has(other) && !seen.has(other));
    if (next.length === 1) seen.add(chain[chain.push(next[0]) - 1]);
  }
  return chain;
}

/** Rows that go to and fro like a path on a hillside: beside the item the chain starts from, or below everything. */
function fold(start: Position, chain: string[], board: Board, positions: Positions): [string, Position][] {
  const columns = isNarrow() ? 2 : 4;
  const cell = (i: number, { x, y }: Position, [dx, dy]: number[]): Position => {
    const row = Math.floor(i / columns), along = i % columns;
    return { x: x + dx * FOLD.x * (row % 2 ? columns - 1 - along : along), y: y + dy * FOLD.y * row };
  };
  for (const way of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) {
    const places = chain.map((_, i) => cell(i + 1, start, way));
    if (places.every(place => board.free(place))) return chain.map((id, i) => [id, places[i]]);
  }
  const taken = [...positions.values()];
  const corner = { x: Math.min(...taken.map(({ x }) => x)), y: Math.max(...taken.map(({ y }) => y)) + 1.5 * FOLD.y };
  return chain.map((id, i) => [id, cell(i, corner, [1, 1])]);
}

/** Finds places for items that don't have one yet, next to what they are linked to. Nothing else moves. */
export function settle(known: Positions, seed: string, items: string[], pairs: Pair[]): Map<string, Position> {
  const present = new Set(items);
  const positions = new Map([...known].filter(([id]) => present.has(id)));
  if (!positions.size) positions.set(seed, { x: 0, y: 0 });
  const near = neighbours(items, pairs);
  const board = new Board(positions.values());
  for (const [a, b] of pairs) if (positions.has(a) && positions.has(b)) board.join(positions.get(a)!, positions.get(b)!);
  const middle = positions.get(seed) ?? { x: 0, y: 0 };
  // Placed items take turns to gather their new neighbours, and those then gather theirs.
  for (const anchor of positions.keys()) {
    const newcomers = [...near.get(anchor) ?? []].filter(id => near.has(id) && !positions.has(id));
    if (!newcomers.length) continue;
    const at = positions.get(anchor)!;
    const chain = newcomers.length === 1 ? chainFrom(newcomers[0], near, positions) : [];
    if (chain.length > STRAIGHT) {
      for (const [id, position] of fold(at, chain, board, positions)) { positions.set(id, position); board.take(position); }
      continue;
    }
    const away = anchor === seed ? undefined : { x: at.x - middle.x, y: at.y - middle.y };
    for (const [id, position] of surround(at, newcomers, board, away)) { positions.set(id, position); board.join(at, position); }
  }
  const bottom = Math.max(...[...positions.values()].map(({ y }) => y));
  const loose = items.filter(id => !positions.has(id));
  // Linked to each other but to nothing that has a place, such as a path between two other records.
  const start = loose.find(id => near.get(id)!.size === 1) ?? loose.find(id => near.get(id)!.size > 0);
  if (start) return settle(positions.set(start, { x: middle.x, y: bottom + ROOM.y * 1.5 }), seed, items, pairs);
  loose.forEach((id, i) => positions.set(id, {
    x: middle.x + (i % 8 - (Math.min(loose.length, 8) - 1) / 2) * ROOM.x, y: bottom + ROOM.y * (1.5 + Math.floor(i / 8)),
  }));
  return positions;
}

/** Lays everything out again from the start. */
export function arrange(layout: Layout, seed: string, items: string[], pairs: Pair[]): Map<string, Position> {
  if (layout === "radial") return settle(new Map(), seed, items, pairs);
  if (layout === "grid") {
    const columns = Math.max(Math.ceil(Math.sqrt(items.length * 0.9)), 1);
    return new Map(items.map((id, i) => [id, { x: (i % columns) * ROOM.x * 1.1, y: Math.floor(i / columns) * ROOM.y * 1.15 }]));
  }
  // Columns by distance from the seed, each as many items wide as it needs to stay on screen.
  const near = neighbours(items, pairs);
  const distance = new Map([[seed, 0]]);
  for (const [id, steps] of distance) for (const other of near.get(id) ?? []) if (!distance.has(other)) distance.set(other, steps + 1);
  const farthest = Math.max(...distance.values());
  const levels: string[][] = [];
  for (const id of items) (levels[distance.get(id) ?? farthest + 1] ??= []).push(id);
  const positions = new Map<string, Position>();
  let left = 0;
  for (const [i, level] of levels.filter(Boolean).entries()) {
    const chain = levels.slice(i).every(({ length }) => length === 1) ? levels.slice(i).flat() : [];
    if (chain.length > STRAIGHT) {
      const start = { x: left, y: 0 };
      return new Map([...positions, [chain[0], start], ...fold(start, chain.slice(1), new Board([]), positions)]);
    }
    const rows = Math.max(Math.min(level.length, 8), Math.ceil(Math.sqrt(level.length * 1.4)));
    const columns = Math.ceil(level.length / rows);
    level.forEach((id, i) => {
      const [column, row] = [Math.floor(i / rows), i % rows];
      const height = Math.min(rows, level.length - column * rows);
      positions.set(id, { x: left + column * ROOM.x * 1.1, y: (row - (height - 1) / 2) * ROOM.y * 1.05 });
    });
    left += columns * ROOM.x * 1.1 + 90;
  }
  return positions;
}
