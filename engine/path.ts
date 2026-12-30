import { TYPE } from "../contract/release.ts";
import { LIMITS, type Kind } from "../contract/explorer.ts";
import type { Budget } from "./run.ts";
import { ENTITY, type Scope } from "./scope.ts";

/**
 * Shortest paths between two records, following links either way. It searches from both
 * ends and meets in the middle, which visits far fewer records than searching from one.
 * Classes are not stepping stones: two records of one class are not connected by it.
 */
export function shortestPaths(scope: Scope, from: number, to: number, hops: number, kind: Kind | undefined, budget: Budget) {
  if (from === to) return [];
  const { firstEdge, edges, predicate, source, category, ids, rank, byRank } = scope.at;
  const isType = scope.find(TYPE);
  const links = (item: number, visit: (neighbour: number, fact: number) => void) => {
    for (let i = firstEdge[item]; i < firstEdge[item + 1]; i++) {
      budget.spend();
      const fact = edges[i] >>> 1;
      if (predicate[fact] === isType || kind && scope.kind(source[fact]) !== kind) continue;
      const neighbour = scope.neighbour(edges[i]);
      if (category[neighbour] === ENTITY) visit(neighbour, fact);
    }
  };
  const linksOf = (item: number) => firstEdge[item + 1] - firstEdge[item];

  const sides = [from, to].map(start => {
    // The number of links from this end plus one, and 0 where the search hasn't been.
    const step = new Uint8Array(ids.length);
    step[start] = 1;
    return { step, edge: [start], work: linksOf(start), radius: 0 };
  });
  let meeting: number[] = [];
  while (!meeting.length && sides[0].radius + sides[1].radius < hops && sides.every(side => side.edge.length > 0)) {
    // One record with thousands of links costs more than a hundred with two each, so count the links.
    const [near, far] = sides[0].work <= sides[1].work ? sides : [sides[1], sides[0]];
    const reached: number[] = [];
    near.radius++;
    near.work = 0;
    for (const item of near.edge) {
      links(item, neighbour => {
        if (near.step[neighbour]) return;
        near.step[neighbour] = near.radius + 1;
        near.work += linksOf(neighbour);
        reached.push(neighbour);
      });
    }
    near.edge = reached;
    meeting = reached.filter(item => far.step[item]);
  }

  /**
   * Ways back from an item to one end, always stepping closer, best evidence first. It works
   * out the next one only when asked, because there can be billions of them.
   */
  function* back(item: number, step: Uint8Array): Generator<number[]> {
    if (step[item] === 1) return yield [];
    const closer = new Map<number, number>();
    links(item, (neighbour, fact) => {
      if (step[neighbour] !== step[item] - 1) return;
      const known = closer.get(neighbour);
      if (known === undefined || fact < known) closer.set(neighbour, fact);
    });
    for (const [neighbour, fact] of [...closer].sort(([a], [b]) => rank[a] - rank[b])) {
      for (const rest of back(neighbour, step)) yield [fact, ...rest];
    }
  }

  const paths: number[][] = [];
  for (const place of Uint32Array.from(meeting, item => rank[item]).sort()) {
    for (const first of back(byRank[place], sides[0].step)) {
      const start = first.toReversed();
      for (const end of back(byRank[place], sides[1].step)) {
        // One more than anyone sees, so the caller knows that some were left out.
        if (paths.push([...start, ...end]) > LIMITS.paths) return paths;
      }
    }
  }
  return paths;
}
