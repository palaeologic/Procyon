import type { Change, Fact } from "../contract/explorer.ts";
import { Stopped, type Run } from "./run.ts";
import type { Scope } from "./scope.ts";

const MOST = 100_000;

/** A statement in one of the two versions. It only becomes a fact when someone looks at its page. */
export interface Difference { change: Change["change"]; fact: () => Fact }

/** What was added to and removed from some graphs, for one item or for every item in label order. */
export function differences(current: Scope, previous: Scope, graphs: string[], id: string | undefined, run: Run): Difference[] {
  const place = (scope: Scope) => graphs.map(graph => scope.graphs.findIndex(other => other.id === graph));
  const [now, before] = [place(current), place(previous)];
  const changed = graphs.flatMap((_, i) =>
    current.graphs[now[i]].sha256 === previous.graphs[before[i]].sha256 ? [] : [i]);
  if (!changed.length) return [];
  const sides = [
    { change: "Added", scope: current, graphs: new Map(changed.map(i => [now[i], i])) },
    { change: "Removed", scope: previous, graphs: new Map(changed.map(i => [before[i], i])) },
  ] as const;
  const found: Difference[] = [];

  const compare = (items: [now: number | undefined, before: number | undefined], bothEnds: boolean) => {
    const rows = items.map((item, side) =>
      item === undefined ? [] : [...statements(sides[side].scope, item, sides[side].graphs, bothEnds)]);
    run.tick(rows[0].length + rows[1].length + 1);
    if (rows[0].length === rows[1].length && rows[0].every((row, i) => row.key === rows[1][i].key)) return;
    sides.forEach(({ change }, side) => {
      const others = new Set(rows[1 - side].map(row => row.key));
      for (const { key, fact } of rows[side]) if (!others.has(key)) found.push({ change, fact });
    });
    if (found.length > MOST) throw new Stopped("budget");
  };

  if (id !== undefined) {
    compare([current.find(id), previous.find(id)], true);
    return found;
  }
  // Each statement is met once, from its subject.
  const then = Int32Array.from(current.at.ids, name => previous.find(name) ?? -1);
  const same = unchanged(current, previous, then, sides.map(({ scope, graphs }) => scope.graphs.map((_, i) => graphs.get(i) ?? -1)));
  for (const item of current.at.byRank) {
    run.tick();
    if (then[item] < 0) compare([item, undefined], false);
    else if (!same(item)) compare([item, then[item]], false);
  }
  const known = new Uint8Array(previous.at.ids.length);
  for (const item of then) if (item >= 0) known[item] = 1;
  for (const item of previous.at.byRank) if (!known[item]) compare([undefined, item], false);
  return found;
}

/**
 * Tells whether an item says exactly the same in both versions, in the same order. Most items
 * do, and comparing positions settles those without building any text. `then` holds each
 * item's place in the earlier version, and `places` the compared graphs as each side numbers them.
 */
function unchanged({ at: a }: Scope, { at: b }: Scope, then: Int32Array, [mine, theirs]: number[][]) {
  return (item: number): boolean => {
    let i = a.firstEdge[item], j = b.firstEdge[then[item]];
    let iEnd = a.firstEdge[item + 1], jEnd = b.firstEdge[then[item] + 1];
    for (;;) {
      while (i < iEnd && (a.edges[i] & 1 || mine[a.source[a.edges[i] >>> 1]] < 0)) i++;
      while (j < jEnd && (b.edges[j] & 1 || theirs[b.source[b.edges[j] >>> 1]] < 0)) j++;
      if (i === iEnd || j === jEnd) break;
      const [f, g] = [a.edges[i++] >>> 1, b.edges[j++] >>> 1];
      if (then[a.object[f]] !== b.object[g] || then[a.predicate[f]] !== b.predicate[g] || mine[a.source[f]] !== theirs[b.source[g]]) return false;
    }
    if (i < iEnd || j < jEnd) return false;
    [i, j, iEnd, jEnd] = [a.firstValue[item], b.firstValue[then[item]], a.firstValue[item + 1], b.firstValue[then[item] + 1]];
    for (;;) {
      while (i < iEnd && mine[a.valueSource[i]] < 0) i++;
      while (j < jEnd && theirs[b.valueSource[j]] < 0) j++;
      if (i === iEnd || j === jEnd) return i === iEnd && j === jEnd;
      if (a.values[i] !== b.values[j] || a.datatypes[i] !== b.datatypes[j] || a.languages[i] !== b.languages[j] ||
          then[a.valuePredicate[i]] !== b.valuePredicate[j] || mine[a.valueSource[i]] !== theirs[b.valueSource[j]]) return false;
      i++;
      j++;
    }
  };
}

function* statements(scope: Scope, item: number, graphs: ReadonlyMap<number, number>, bothEnds: boolean) {
  const { at } = scope;
  for (let i = at.firstEdge[item]; i < at.firstEdge[item + 1]; i++) {
    const fact = at.edges[i] >>> 1;
    const graph = graphs.get(at.source[fact]);
    if (graph === undefined || !bothEnds && at.edges[i] & 1) continue;
    const [direction, predicate, neighbour] = [at.edges[i] & 1, at.ids[at.predicate[fact]], at.ids[scope.neighbour(at.edges[i])]];
    yield { key: `${graph} ${direction} ${predicate} ${neighbour}`, fact: () => scope.fact(fact) };
  }
  for (let i = at.firstValue[item]; i < at.firstValue[item + 1]; i++) {
    const graph = graphs.get(at.valueSource[i]);
    if (graph === undefined) continue;
    const value = JSON.stringify([at.values[i], at.datatypes[i], at.languages[i]]);
    yield { key: `${graph} = ${at.ids[at.valuePredicate[i]]} ${value}`, fact: () => scope.attribute(item, i) };
  }
}
