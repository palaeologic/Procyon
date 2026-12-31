/** Rows of boxes with lines between them. Pure geometry: nothing here knows what a class is. */

export interface Size { width: number; height: number }
export interface Point { x: number; y: number }
/** A line between two boxes. One without a name says that `from` is a kind of `to`, which goes above it. */
export interface Line { id: string; from: string; to: string; name?: Size }
/** `tip` is where a line arrives, and `turn` the way it points there, in degrees from "to the right". */
export interface Route { path: string; name?: Point; tip: Point; turn: number }
export interface Frame extends Point, Size { title: string }
/** Boxes and names are given by their middle, and frames by their corner. */
export interface Drawing extends Size { boxes: Map<string, Point>; lines: Map<string, Route>; frames: Frame[] }
/** A finished piece of a drawing that can still go anywhere. `knots` say how hard it is to follow. */
export interface Block extends Size { knots: number; place: (at: Point, room: Size, into: Drawing) => void }

export interface Way {
  /** Columns from left to right in place of rows from top to bottom. */
  sideways?: boolean;
  /** Links may point up as well as down, which takes fewer rows. */
  low?: boolean;
  /** A row that is longer gives some of its boxes to the next one. */
  most?: number;
  /** Boxes in frames, side by side: the number of the frame for each box, and the titles. */
  frames?: { of: ReadonlyMap<string, number>; titles: string[] };
}

/** Room between boxes, beside a line that passes them, between a box and a name, and between two rows without names. */
export const ROOM = { box: 20, line: 14, name: 24, row: 42 };
/** Room inside a frame at its sides and above, for the title, and between two frames. */
export const FRAME = { side: 20, title: 40, apart: 20 };
/** Links from a box to itself hang on its side. */
const LOOP = { reach: 26, height: 25 };

/** Where on the side of an item its lines meet, counted from the middle. */
interface Port { at: number }
/** One piece of a line, seen from one end. */
interface Tie { to: Item; weight: number; here: Port; there: Port }
type Side = "up" | "down";
/** What takes a place in a row: a box, the name of a link, or a line that passes through. A stem is one line for all kinds of a class. */
interface Item extends Record<Side, Tie[]> {
  box?: string; name?: Line; stem?: true; frame: number;
  /** Its size along the row and across it, and its place in the row, first by number and then in pixels. */
  length: number; depth: number; row: number; order: number; x: number;
  ports: Map<string, Port>;
}
interface Path { line: Line; items: Item[] }

export const sum = (numbers: Iterable<number>) => [...numbers].reduce((a, b) => a + b, 0);
function groupBy<T, K>(things: T[], keyOf: (thing: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const thing of things) groups.set(keyOf(thing), [...groups.get(keyOf(thing)) ?? [], thing]);
  return groups;
}

/**
 * Broader classes above narrower ones, in as few rows as that takes. The name of each link has a
 * place of its own between two rows, so no name can lie on another, and long lines go around boxes.
 */
export function layer(boxes: ReadonlyMap<string, Size>, lines: Line[], { sideways = false, low = false, most = Infinity, frames }: Way = {}): Block {
  const length = ({ width, height }: Size) => sideways ? height : width, depth = ({ width, height }: Size) => sideways ? width : height;
  const loops = groupBy(lines.filter(({ from, to }) => from === to), ({ from }) => from);
  const loopRoom = (id = "") => !loops.has(id) ? 0 : sideways ? loops.get(id)!.length * LOOP.height + 4 : LOOP.reach + Math.max(...loops.get(id)!.map(({ name }) => name!.width));
  const loopDepth = (id: string) => !loops.has(id) ? 0 : sideways ? Math.max(...loops.get(id)!.map(({ name }) => name!.width)) : loops.get(id)!.length * LOOP.height;
  const { ends, rank, moved } = ranks([...boxes.keys()], lines.filter(({ from, to }) => from !== to), id => length(boxes.get(id)!) + loopRoom(id) + ROOM.box, low, most);

  // Names go between two rows of boxes, each where the fewest are. Level 0.5 is between rows 0 and 1.
  const load = new Map<number, number>();
  const named = new Map(ends.filter(({ line }) => line.name).map(({ line, upper, lower }) => {
    const free = Array.from({ length: rank.get(lower)! - rank.get(upper)! }, (_, i) => rank.get(upper)! + i + 0.5);
    const level = free.reduce((best, one) => (load.get(one) ?? 0) < (load.get(best) ?? 0) ? one : best);
    load.set(level, (load.get(level) ?? 0) + length(line.name!) + ROOM.line);
    return [line, level];
  }));
  const levels = [...new Set([...rank.values(), ...load.keys()])].sort((a, b) => a - b), rows = levels.map((): Item[] => []);
  const add = (row: number, frame: number, size: { length: number; depth: number }, more: Partial<Item> = {}): Item => {
    const item: Item = { frame, ...size, row, order: 0, x: 0, up: [], down: [], ports: new Map(), ...more };
    rows[row].push(item);
    return item;
  };
  const items = new Map([...boxes].map(([id, size]) => [id, add(levels.indexOf(rank.get(id)!), frames?.of.get(id) ?? 0, { length: length(size) + loopRoom(id), depth: Math.max(depth(size), loopDepth(id)) }, { box: id })]));
  const stems = new Map([...boxes.keys()].map(id => [id, new Map<number, Item>()]));
  const paths = ends.map(({ line, upper, lower }): Path => {
    const [start, end, stem] = [items.get(upper)!, items.get(lower)!, stems.get(upper)!];
    const between = Array.from({ length: end.row - start.row - 1 }, (_, i) => {
      const row = start.row + 1 + i;
      if (line.name) return named.get(line) === levels[row] ? add(row, start.frame, { length: length(line.name), depth: depth(line.name) }, { name: line }) : add(row, start.frame, { length: 2, depth: 0 });
      // Beside names, each kind needs a way of its own to its box, or its line would run through them.
      if (row === end.row - 1 && !Number.isInteger(levels[row])) return add(row, start.frame, { length: 2, depth: 0 });
      return stem.get(row) ?? stem.set(row, add(row, start.frame, { length: 2, depth: 0 }, { stem: true })).get(row)!;
    });
    const path = { line, items: [start, ...between, end] };
    tie(path);
    return path;
  });

  const crossings = sort(rows);
  for (const item of items.values()) spread(item);
  const apart = (a: Item, b: Item) => (a.length + b.length) / 2 + (a.box && b.box ? ROOM.box : sideways ? ROOM.line / 2 : ROOM.line);
  settle(rows, apart);
  straighten(rows, [...paths.map(({ items }) => items.filter(({ box, stem }) => !box && !stem)), ...[...stems.values()].map(stem => [...stem.values()])], apart);

  // Each frame begins where the last one ends.
  const [before, after, over] = !frames ? [0, 0, 0] : sideways ? [FRAME.title, FRAME.side, FRAME.side] : [FRAME.side, FRAME.side, FRAME.title];
  const reach = (items: Item[]) => ({ from: Math.min(...items.map(({ x, length }) => x - length / 2)) - before, to: Math.max(...items.map(({ x, length }) => x + length / 2)) + after });
  const all = rows.flat(), inside = [...groupBy(all, ({ frame }) => frame)].sort(([a], [b]) => a - b);
  inside.slice(1).forEach(([, items], i) => {
    const shift = reach(inside[i][1]).to + FRAME.apart - reach(items).from;
    for (const item of items) item.x += shift;
  });
  const { from, to } = reach(all), depths = rows.map(row => Math.max(...row.map(({ depth }) => depth))), middles: number[] = [];
  depths.forEach((depth, i) => {
    const gap = !i ? over : Number.isInteger(levels[i]) && Number.isInteger(levels[i - 1]) ? ROOM.row : ROOM.name;
    middles.push((middles.at(-1) ?? 0) + (depths[i - 1] ?? 0) / 2 + gap + depth / 2);
  });
  const whole = [to - from, middles.at(-1)! + depths.at(-1)! / 2 + (frames ? FRAME.side : 0)], [width, height] = sideways ? whole.toReversed() : whole;

  const place = (at: Point, room: Size, into: Drawing) => {
    const [left, top] = [at.x + (room.width - width) / 2, at.y + (room.height - height) / 2];
    const point = (x: number, y: number): Point => sideways ? { x: left + y, y: top + x - from } : { x: left + x - from, y: top + y };
    /** The middle of a box alone. Its loops follow it. */
    const middle = ({ x, box }: Item) => x - loopRoom(box) / 2;
    for (const [id, item] of items) into.boxes.set(id, point(middle(item), middles[item.row]));
    for (const { line, items } of paths) {
      const [first, last] = [items[0], items.at(-1)!], name = items.find(item => item.name);
      const stop = (item: Item, side: Side, half = depths[item.row] / 2) => point(middle(item) + portOf(item, side, line).at, middles[item.row] + (side === "up" ? -half : half));
      const [start, end] = [stop(first, "down", depth(boxes.get(first.box!)!) / 2), stop(last, "up", depth(boxes.get(last.box!)!) / 2)], isDown = line.to === last.box;
      // Straight out of one row, in a curve to the next one, and straight into it.
      const pieces = items.slice(1).map((item, i) => { const [a, b] = [stop(items[i], "down"), stop(item, "up")]; return `L${a.x} ${a.y}${curve(a, b, sideways)}`; });
      into.lines.set(line.id, {
        path: `M${start.x} ${start.y}${pieces.join("")}L${end.x} ${end.y}`, name: name && point(name.x, middles[name.row]),
        tip: isDown ? end : start, turn: (sideways ? 0 : 90) + (isDown ? 0 : 180),
      });
    }
    for (const [id, own] of loops) own.forEach((line, i) => into.lines.set(line.id, loop(into.boxes.get(id)!, boxes.get(id)!, line.name!, sideways, i - (own.length - 1) / 2, i)));
    if (frames) for (const [frame, items] of inside) {
      const { from, to } = reach(items);
      into.frames.push({ ...point(from, 0), width: sideways ? width : to - from, height: sideways ? to - from : height, title: frames.titles[frame] });
    }
  };
  return { width, height, knots: crossings + moved, place };
}

const curve = (a: Point, b: Point, sideways: boolean) => sideways ? `C${(a.x + b.x) / 2} ${a.y} ${(a.x + b.x) / 2} ${b.y} ${b.x} ${b.y}`
  : `C${a.x} ${(a.y + b.y) / 2} ${b.x} ${(a.y + b.y) / 2} ${b.x} ${b.y}`;

/** A link from a box to itself, on its right, or below it when the others go sideways. */
function loop({ x, y }: Point, { width, height }: Size, name: Size, sideways: boolean, fromMiddle: number, i: number): Route {
  if (sideways) {
    const bottom = y + height / 2, at = { x, y: bottom + 4 + LOOP.height * (i + 0.5) }, edge = width / 2 - 12 - 5 * i, half = Math.min(name.width / 2, edge - 6);
    return { name: at, tip: { x: x - edge, y: bottom }, turn: -90, path: `M${x + edge} ${bottom}Q${x + edge} ${at.y} ${x + half} ${at.y}M${x - half} ${at.y}Q${x - edge} ${at.y} ${x - edge} ${bottom}` };
  }
  const edge = x + width / 2, far = edge + LOOP.reach * 1.2, at = { x: edge + LOOP.reach + name.width / 2, y: y + fromMiddle * LOOP.height };
  return { name: at, tip: { x: edge, y: at.y + 5 }, turn: 180, path: `M${edge} ${at.y - 5}C${far} ${at.y - 9} ${far} ${at.y + 9} ${edge} ${at.y + 5}` };
}

/** Which row each box is in, which end of each line is the upper one, and how many boxes moved down because a row was too long. */
function ranks(ids: string[], lines: Line[], room: (id: string) => number, low: boolean, most: number) {
  const below = new Map(ids.map(id => [id, new Map<string, number>()])), above = new Map(ids.map(id => [id, new Map<string, number>()]));
  const leads = (from: string, to: string) => {
    const seen = new Set([from]);
    for (const id of seen) for (const next of below.get(id)!.keys()) seen.add(next);
    return seen.has(to);
  };
  const rank = new Map<string, number>();
  const highest = (id: string): number => {
    if (!rank.has(id)) rank.set(id, Math.max(-1, ...[...above.get(id)!.keys()].map(highest)) + 1);
    return rank.get(id)!;
  };
  const rankAll = () => { rank.clear(); ids.forEach(highest); };
  const join = (line: Line, wanted: string[]) => {
    const [upper, lower] = leads(wanted[1], wanted[0]) ? wanted.toReversed() : wanted, weight = line.name ? 1 : 3;
    below.get(upper)!.set(lower, (below.get(upper)!.get(lower) ?? 0) + weight);
    above.get(lower)!.set(upper, (above.get(lower)!.get(upper) ?? 0) + weight);
    return { line, upper, lower };
  };
  const links = lines.filter(({ name }) => name), ends = lines.filter(({ name }) => !name).map(line => join(line, [line.to, line.from]));
  while (links.length) {
    if (low) rankAll();
    // A link between two rows costs nothing, whichever way it points. One within a row pushes a box down, so it waits.
    const next = low ? Math.max(links.findIndex(({ from, to }) => rank.get(from) !== rank.get(to)), 0) : 0, [line] = links.splice(next, 1);
    ends.push(join(line, low && rank.get(line.from)! > rank.get(line.to)! ? [line.to, line.from] : [line.from, line.to]));
  }
  rankAll();
  // A box with more lines down than up goes as far down as it can, which makes them shorter.
  for (let again = true, turn = 0; again && turn < 20; turn++) {
    again = false;
    for (const id of ids) {
      const downs = below.get(id)!;
      if (sum(downs.values()) <= sum(above.get(id)!.values())) continue;
      const lowest = Math.min(...[...downs.keys()].map(other => rank.get(other)!)) - 1;
      again ||= lowest > rank.get(id)!;
      rank.set(id, lowest);
    }
  }
  const first = Math.min(...rank.values());
  for (const [id, row] of rank) rank.set(id, row - first);
  // From a row that is too long, those move down that take the fewest others along, and the last ones by name first.
  const push = (id: string, row: number): string[] => rank.get(id)! >= row ? [] : [id, ...[...below.get(id)!.keys()].flatMap(lower => push(lower, row + 1))];
  let moved = 0;
  for (let row = 0; row <= Math.max(...rank.values()); row++) {
    const here = ids.filter(id => rank.get(id) === row);
    let length = sum(here.map(room));
    while (length > most && here.length > 1) {
      const moves = here.map(id => new Set(push(id, row + 1))), cheapest = moves.reduce((best, { size }, i) => size <= moves[best].size ? i : best, 0);
      for (const id of moves[cheapest]) rank.set(id, rank.get(id)! + 1);
      length -= room(here.splice(cheapest, 1)[0]);
      moved++;
    }
  }
  return { ends, rank, moved };
}

/** All kinds of a class arrive at one port. Each link has a port of its own. */
function portOf(item: Item, side: Side, line: Line): Port {
  const key = side + (line.name && item.box ? line.id : "");
  return item.ports.get(key) ?? item.ports.set(key, { at: 0 }).get(key)!;
}
/** Ties the items of a line to each other. The longer a line, the more it wants to be straight. */
function tie({ line, items }: Path) {
  items.slice(1).forEach((b, i) => {
    const a = items[i], here = portOf(a, "down", line), there = portOf(b, "up", line);
    if (a.down.some(({ to, here: known }) => to === b && known === here)) return;
    // A kind that has a way of its own through the names comes out of it straight above its box.
    const weight = !a.box && !b.box ? 8 : a.box && b.box ? 2 : line.name ? 1.5 : b.box && !a.stem ? 20 : 3;
    a.down.push({ to: b, weight, here, there });
    b.up.push({ to: a, weight, here: there, there: here });
  });
}

/** Puts each row in an order in which few lines cross, and says how many still do. */
function sort(rows: Item[][]): number {
  const number = (row: Item[]) => row.forEach((item, i) => { item.order = i; });
  // Start with a walk along the lines, so that what belongs together is together.
  const seen = new Set<Item>(), walk = rows.map((): Item[] => []);
  const visit = (item: Item) => {
    if (seen.has(item)) return;
    seen.add(item);
    walk[item.row].push(item);
    // A stem goes on in the middle of the kinds beside it.
    const next = item.down.map(({ to }) => to), beside = next.filter(({ stem }) => !stem), half = beside.length >> 1;
    [...beside.slice(0, half), ...next.filter(({ stem }) => stem), ...beside.slice(half), ...item.up.map(({ to }) => to)].forEach(visit);
  };
  rows.flat().forEach(visit);
  walk.forEach((row, i) => { rows[i] = row.sort((a, b) => a.frame - b.frame); number(row); });

  const crossings = () => sum(rows.map((row, i) => {
    // Going along the row, each line crosses those before it that end further on. A tree of sums counts them quickly.
    const ends = new Array<number>((rows[i + 1]?.length ?? 0) + 1).fill(0);
    let count = 0, before = 0;
    for (const item of row) {
      const orders = item.down.map(({ to }) => to.order + 1);
      for (const order of orders) { count += before; for (let at = order; at; at -= at & -at) count -= ends[at]; }
      for (const order of orders) for (let at = order; at < ends.length; at += at & -at) ends[at]++;
      before += orders.length;
    }
    return count;
  }));
  /** How much more often the lines of two neighbours cross in this order than in the other. */
  const worse = (a: Item, b: Item) => {
    let count = 0;
    for (const side of ["up", "down"] as const) for (const one of a[side]) for (const other of b[side]) count += Math.sign(one.to.order - other.to.order);
    return count;
  };
  let best = { count: crossings(), rows: rows.map(row => [...row]) };
  for (let sweep = 0; sweep < 24 && best.count; sweep++) {
    for (const row of sweep % 2 ? rows.toReversed() : rows) {
      const wish = new Map(row.map(item => {
        const near = item[sweep % 2 ? "down" : "up"].map(({ to }) => to.order).sort((a, b) => a - b), half = near.length >> 1;
        return [item, !near.length ? item.order : sweep % 4 < 2 ? sum(near) / near.length : (near[(near.length - 1) >> 1] + near[half]) / 2];
      }));
      row.sort((a, b) => a.frame - b.frame || wish.get(a)! - wish.get(b)! || a.order - b.order);
      number(row);
    }
    for (let turn = 0; turn < 4; turn++) for (const row of rows) for (let i = 1; i < row.length; i++) {
      if (row[i - 1].frame !== row[i].frame || worse(row[i - 1], row[i]) <= 0) continue;
      [row[i - 1], row[i]] = [row[i], row[i - 1]];
      number(row);
    }
    const count = crossings();
    if (count < best.count) best = { count, rows: rows.map(row => [...row]) };
  }
  best.rows.forEach((row, i) => { rows[i] = row; number(row); });
  return best.count;
}

/** Spreads the ports of a box along its sides, in the order in which their lines leave. */
function spread(item: Item) {
  for (const side of ["up", "down"] as const) {
    const ports = [...groupBy(item[side], ({ here }) => here)].map(([port, ties]) => ({ port, order: sum(ties.map(({ to }) => to.order)) / ties.length })).sort((a, b) => a.order - b.order);
    const step = Math.min(18, (item.length - 28) / Math.max(ports.length - 1, 1));
    ports.forEach(({ port }, i) => { port.at = (i - (ports.length - 1) / 2) * step; });
  }
}

/** Moves everything as close to what it is tied to as the order in its row and the room between two items allow. */
function settle(rows: Item[][], apart: (a: Item, b: Item) => number) {
  /** Gives each item the place it wishes for, or the closest one. Says how far the farthest one moved. */
  const place = (row: Item[], wish: (item: Item) => [x: number, weight: number]) => {
    // Neighbours whose wishes contradict each other meet in the middle, and then move as one.
    const groups: { total: number; weight: number; first: number }[] = [], offsets: number[] = [];
    row.forEach((item, i) => {
      offsets.push(i ? offsets[i - 1] + apart(row[i - 1], item) : 0);
      const [x, weight] = wish(item), group = { total: (x - offsets[i]) * weight, weight, first: i };
      for (let last = groups.at(-1); last && last.total / last.weight > group.total / group.weight; last = groups.at(-1)) {
        group.total += last.total;
        group.weight += last.weight;
        group.first = groups.pop()!.first;
      }
      groups.push(group);
    });
    let farthest = 0;
    groups.forEach(({ total, weight, first }, i) => {
      for (let at = first; at < (groups[i + 1]?.first ?? row.length); at++) {
        const x = total / weight + offsets[at];
        farthest = Math.max(farthest, Math.abs(x - row[at].x));
        row[at].x = x;
      }
    });
    return farthest;
  };
  for (const row of rows) place(row, () => [0, 1]);
  const pull = (item: Item): [number, number] => {
    let total = 0, all = 0;
    for (const side of [item.up, item.down]) for (const { to, weight, here, there } of side) { total += (to.x + there.at - here.at) * weight; all += weight; }
    return all ? [total / all, all] : [item.x, 0.01];
  };
  for (let sweep = 0, farthest = 1; sweep < 200 && farthest > 0.2; sweep++) farthest = Math.max(...(sweep % 2 ? rows.toReversed() : rows).map(row => place(row, pull)));
}

/** Lets each long line run straight, in line with one of its ends if there is room. */
function straighten(rows: Item[][], runs: Item[][], apart: (a: Item, b: Item) => number) {
  for (const run of runs) {
    if (run.length < 2) continue;
    const least = Math.max(...run.map(item => { const before = rows[item.row][item.order - 1]; return before ? before.x + apart(before, item) : -Infinity; }));
    const most = Math.min(...run.map(item => { const after = rows[item.row][item.order + 1]; return after ? after.x - apart(item, after) : Infinity; }));
    if (least > most) continue;
    const ends = [run[0].up[0], run.at(-1)!.down[0]].map(({ to, there }) => to.x + there.at), fits = ends.map(x => Math.max(least, Math.min(most, x)));
    const x = fits.find((x, i) => x === ends[i]) ?? fits[0];
    for (const item of run) item.x = x;
  }
}
