/** Fits the drawing of an ontology into a room. Pure geometry: nothing here knows what a class is. */
import { FRAME, layer, ROOM, sum, type Block, type Drawing, type Line, type Point, type Size, type Way } from "./layers";

/** Boxes that belong together. With a title they get a frame. */
export interface Part { title?: string; boxes: string[] }

/** What isn't linked goes side by side or one below the other, in whichever shapes show everything the largest. */
export function draw(parts: Part[], boxes: ReadonlyMap<string, Size>, lines: Line[], room: Size): Drawing {
  const home = new Map(parts.flatMap(({ boxes }, i) => boxes.map(id => [id, i]))), titled = parts.some(({ title }) => title);
  const pairs = lines.map(({ from, to }): [string, string] => [from, to]);
  // Parts that are linked to each other are laid out together. All others are on their own.
  const pieces = gather(parts, pairs.map(([from, to]) => [parts[home.get(from)!], parts[home.get(to)!]])).map(group => {
    const ids = group.flatMap(({ boxes }) => boxes), [{ title }, ...others] = group;
    const frames = others.length ? { of: home, titles: parts.map(({ title = "" }) => title) } : undefined;
    return { title: others.length ? undefined : title, sets: (frames ? [ids] : gather(ids, pairs)).map(set => shapes(set, boxes, lines, room, frames)) };
  });
  let best: { score: number; block: Block } | undefined;
  for (let width = 240; width < 8000; width *= 1.12) for (const ease of [0.02, 1]) {
    const inner = titled ? width - 2 * FRAME.side : width;
    // Of the shapes that fit this width, the lowest one, or the simplest one. If none does, the narrowest.
    const effort = (block: Block) => block.width > inner ? 1e6 + block.width : block.height * (1 + block.knots * ease);
    const block = pack(pieces.map(({ title, sets }) => {
      const content = pack(sets.map(set => set.reduce((best, one) => effort(one) < effort(best) ? one : best)).sort((a, b) => b.height - a.height), inner, ROOM.row);
      return title === undefined ? content : framed(content, title);
    }), width, FRAME.apart);
    // Once everything fits at full size, the simplest drawing wins.
    const scale = Math.min(room.width / block.width, room.height / block.height), score = Math.min(scale, 1) * 0.99 ** block.knots + scale / 100;
    if (!best || score > best.score) best = { score, block };
  }
  const { width, height, place } = best!.block, drawing: Drawing = { width, height, boxes: new Map(), lines: new Map(), frames: [] };
  place({ x: 0, y: 0 }, drawing, drawing);
  return drawing;
}

/** Sets of things that are linked to each other in any way, in their old order. */
export function gather<T>(things: T[], pairs: [T, T][]): T[][] {
  const near = new Map(things.map(thing => [thing, new Set([thing])])), sets = new Map<T, T[]>();
  for (const [a, b] of pairs) { near.get(a)?.add(b); near.get(b)?.add(a); }
  for (const thing of things) {
    if (sets.has(thing)) continue;
    const found = new Set([thing]), set: T[] = [];
    for (const one of found) for (const other of near.get(one) ?? []) found.add(other);
    for (const one of found) sets.set(one, set);
  }
  for (const thing of things) sets.get(thing)!.push(thing);
  return [...new Set(sets.values())];
}

/** The same boxes in rows of different lengths, from top to bottom and from left to right. */
function shapes(ids: string[], boxes: ReadonlyMap<string, Size>, all: Line[], room: Size, frames: Way["frames"]): Block[] {
  const own = new Map(ids.map(id => [id, boxes.get(id)!])), lines = all.filter(({ from }) => own.has(from));
  const links = lines.filter(({ name }) => name), hasKinds = links.length < lines.length;
  if (own.size === 1) return [layer(own, lines, { frames })];
  return (links.length ? [false, true] : [false]).flatMap(low => [false, true].flatMap(sideways => {
    // About how long a row is when everything together has the shape of the room.
    const space = sum([...own.values()].map(({ width, height }) => (width + ROOM.box) * (height + (sideways ? ROOM.box : 2 * ROOM.name))));
    const length = Math.sqrt(space * (sideways ? room.height / room.width : room.width / room.height));
    return [Infinity, 2, 1.6, 1.3, 1, 0.8].map(part => {
      const block = layer(own, lines, { low, sideways, most: part * length, frames });
      // Broader classes belong above narrower ones, unless that makes everything much smaller.
      return sideways && hasKinds ? { ...block, knots: block.knots + 16 } : block;
    });
  }));
}

/** In rows from left to right. What is alone in its row or lower than its neighbours gets the rest of the room. */
function pack(blocks: Block[], width: number, apart: number): Block {
  const rows: Block[][] = [];
  let used = Infinity;
  for (const block of blocks) {
    if (used + apart + block.width > width) { rows.push([]); used = -apart; }
    rows.at(-1)!.push(block);
    used += apart + block.width;
  }
  const sizes = rows.map(row => ({ width: sum(row.map(({ width }) => width + apart)) - apart, height: Math.max(...row.map(({ height }) => height)) }));
  return {
    width: Math.max(...sizes.map(({ width }) => width)), height: sum(sizes.map(({ height }) => height + apart)) - apart, knots: sum(blocks.map(({ knots }) => knots)),
    place: (at, room, into) => {
      let y = at.y;
      rows.forEach((row, i) => {
        const { width, height } = sizes[i], more = (room.width - width) / row.length;
        let x = at.x;
        for (const block of row) { block.place({ x, y }, { width: block.width + more, height }, into); x += block.width + more + apart; }
        y += height + apart;
      });
    },
  };
}

function framed({ width, height, knots, place }: Block, title: string): Block {
  const { side, title: top } = FRAME;
  return {
    width: width + 2 * side, height: height + top + side, knots,
    place: (at, room, into) => {
      into.frames.push({ ...at, ...room, title });
      place({ x: at.x + side, y: at.y + top }, { width: room.width - 2 * side, height: room.height - top - side }, into);
    },
  };
}

/** The closest place in the direction of an arrow key. */
export function toward(places: Iterable<[string, Point]>, { x, y }: Point, [dx, dy]: number[]): string | undefined {
  let best: { id: string; cost: number } | undefined;
  for (const [id, at] of places) {
    const along = (at.x - x) * dx + (at.y - y) * dy, cost = along + 2 * Math.abs((at.x - x) * dy + (at.y - y) * dx);
    if (along > 1 && (!best || cost < best.cost)) best = { id, cost };
  }
  return best?.id;
}
