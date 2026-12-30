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
  const isType = scope.find(TYPE);
  const links = (item: number, visit: (neighbour: number, fact: number) => void) => {
    const { firstEdge, edges, predicate, source, category } = scope.at;
    for (let i = firstEdge[item]; i < firstEdge[item + 1]; i++) {
      budget.spend();
      const fact = edges[i] >>> 1;
      if (predicate[fact] === isType || kind && scope.kind(source[fact]) !== kind) continue;
      const neighbour = scope.neighbour(edges[i]);
      if (category[neighbour] === ENTITY) visit(neighbour, fact);
    }
  };

  const sides = [from, to].map(start => ({ distance: new Map([[start, 0]]), edge: [start], radius: 0 }));
  let meeting: number[] = [];
  while (!meeting.length && sides[0].radius + sides[1].radius < hops && sides.every(side => side.edge.length > 0)) {
    const [near, far] = sides[0].edge.length <= sides[1].edge.length ? sides : [sides[1], sides[0]];
    const reached: number[] = [];
    near.radius++;
    for (const item of near.edge) {
      links(item, neighbour => {
        if (near.distance.has(neighbour)) return;
        near.distance.set(neighbour, near.radius);
        reached.push(neighbour);
      });
    }
    near.edge = reached;
    meeting = reached.filter(item => far.distance.has(item));
  }

  /** Every way back from an item to one end, always stepping closer, best evidence first. */
  function* back(item: number, distance: Map<number, number>): Generator<number[]> {
    const left = distance.get(item)!;
    if (left === 0) return yield [];
    const closer = new Map<number, number>();
    links(item, (neighbour, fact) => {
      if (distance.get(neighbour) !== left - 1) return;
      const known = closer.get(neighbour);
      if (known === undefined || fact < known) closer.set(neighbour, fact);
    });
    for (const [neighbour, fact] of inLabelOrder(closer)) {
      for (const rest of back(neighbour, distance)) yield [fact, ...rest];
    }
  }
  const inLabelOrder = <T>(found: Map<number, T>) =>
    [...found].sort(([a], [b]) => scope.at.rank[a] - scope.at.rank[b]);

  const paths: number[][] = [];
  for (const [middle] of inLabelOrder(new Map(meeting.map(item => [item, true])))) {
    for (const first of back(middle, sides[0].distance)) {
      const start = first.toReversed();
      for (const end of back(middle, sides[1].distance)) {
        // One more than anyone sees, so the caller knows that some were left out.
        if (paths.push([...start, ...end]) > LIMITS.paths) return paths;
      }
    }
  }
  return paths;
}
