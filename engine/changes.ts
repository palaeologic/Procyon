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
  for (const item of current.at.byRank) compare([item, previous.find(current.at.ids[item])], false);
  for (const item of previous.at.byRank) {
    if (current.find(previous.at.ids[item]) === undefined) compare([undefined, item], false);
  }
  return found;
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
