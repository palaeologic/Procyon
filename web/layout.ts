/** Where things go on the canvas. Pure geometry: nothing here knows what an item means. */
import type { Layout } from "../contract/session";

export interface Position { x: number; y: number }
export type Positions = ReadonlyMap<string, Position>;
/** Two items with a link between them. */
export type Pair = readonly [string, string];

/** Size of an item, and the least space between two of them. */
export const ITEM = { width: 96, height: 62 };
const ROOM = { x: ITEM.width + 12, y: ITEM.height + 12 };

/**
 * Rings are a little wider than tall, like most screens. These sizes put a first page of 25
 * neighbours, and one place for "more", in two rings that fit a laptop screen at full size.
 */
const FIRST = { x: 174, y: 144 };
const NEXT = { x: 112, y: 84 };

/** Remembers which places are taken, in cells the size of an item. */
class Board {
  private readonly cells = new Map<number, Position[]>();

  constructor(taken: Iterable<Position>) {
    for (const position of taken) this.take(position);
  }

  take(position: Position) {
    const key = cell(position.x, position.y), known = this.cells.get(key);
    if (known) known.push(position);
    else this.cells.set(key, [position]);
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
}
const cell = (x: number, y: number) => Math.round(x / ROOM.x) * 1_000_003 + Math.round(y / ROOM.y);

interface Place { angle: number; position: Position }

/**
 * Evenly filled places on one ring, clockwise from near the top. Items are wider than tall,
 * so they need more of the ring at its top and bottom than at its sides. `shift` turns the
 * whole ring by a part of the space between two places.
 */
function ring(number: number, count: number, shift: number): Place[] {
  const key = [number, count, shift].join();
  const known = rings.get(key);
  if (known) return known;
  const [rx, ry] = [FIRST.x + NEXT.x * number, FIRST.y + NEXT.y * number];
  const steps = 1440 * Math.ceil((number + 1) / 4);
  const filled = [0];
  for (let i = 0; i < steps; i++) {
    const angle = (2 * Math.PI * i) / steps;
    filled.push(filled[i] + Math.max(rx * Math.abs(Math.cos(angle)) / ROOM.x, ry * Math.abs(Math.sin(angle)) / ROOM.y) * 2 * Math.PI / steps);
  }
  const total = filled[steps];
  const places = Math.min(Math.floor(total), count);
  let step = 0;
  const result = Array.from({ length: places }, (_, i) => {
    while (filled[step + 1] < (total * (i + shift)) / places) step++;
    const angle = (2 * Math.PI * step) / steps;
    return { angle, position: { x: rx * Math.sin(angle), y: -ry * Math.cos(angle) } };
  });
  if (rings.size > 500) rings.clear();
  rings.set(key, result);
  return result;
}
/** Every item surrounds itself with the same few rings. */
const rings = new Map<string, Place[]>();

/** Ways to turn a ring, the most different ones first. */
const SHIFTS = [0, 6, 3, 9, 1, 7, 4, 10, 2, 8, 5, 11].map(twelfth => twelfth / 12);

/** Gives newcomers free places around an item, on the side that faces `away` when there is one. */
function surround(center: Position, newcomers: string[], board: Board, away?: Position): [string, Position][] {
  const direction = away && (away.x || away.y) ? Math.atan2(away.x, -away.y) : undefined;
  const turn = (angle: number) => direction === undefined ? 0
    : Math.abs(Math.atan2(Math.sin(angle - direction), Math.cos(angle - direction)));
  const found: Place[] = [];
  for (let number = 0; found.length < newcomers.length; number++) {
    const missing = newcomers.length - found.length;
    // Spread them evenly if they all fit. If not, turn the ring to where most places are clear.
    let best: Place[] = [];
    for (const count of direction === undefined ? [missing, Infinity] : [Infinity]) {
      for (const [turns, shift] of SHIFTS.entries()) {
        // Nothing clear in four quarters means that the ring is full.
        if (best.length >= missing || turns === 4 && !best.length) break;
        const clear = ring(number, count, shift)
          .map(({ angle, position: { x, y } }) => ({ angle, position: { x: center.x + x, y: center.y + y } }))
          .filter(({ angle, position }) => turn(angle) <= Math.PI * 0.45 && board.free(position));
        if (clear.length > best.length) best = clear;
      }
    }
    best = best.sort((a, b) => turn(a.angle) - turn(b.angle)).slice(0, missing).filter(({ position }) => {
      const free = board.free(position);
      if (free) board.take(position);
      return free;
    });
    // Around the clock within one ring, so labels read in order.
    const start = direction === undefined ? 0 : direction - Math.PI;
    const order = (angle: number) => (angle - start + 4 * Math.PI) % (2 * Math.PI);
    found.push(...best.sort((a, b) => order(a.angle) - order(b.angle)));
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
const FOLD = { x: 206, y: 104 };
/** How many fit side by side at a readable size. A phone has room for two. */
const columnsHere = () => globalThis.innerWidth < 600 ? 2 : 4;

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
  const columns = columnsHere();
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
    for (const [id, position] of surround(at, newcomers, board, away)) positions.set(id, position);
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
