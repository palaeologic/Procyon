/** Shortest paths between two records, in the order of the names on them. They are looked for from both ends, which reads far fewer records than from one. */
import { LIMITS } from "../../contract/explorer.ts";
import { Stopped } from "../../engine/run.ts";
import { ends, lookup, tablesOf } from "./links.ts";
import type { Link } from "./mapping.ts";
import { isRecord, holds, select, texts } from "./query.ts";
import type { Asking, Found, Full, Records } from "./records.ts";
import { all, sql } from "./statement.ts";
import { byName } from "./terms.ts";
import { identify, type Ref } from "./values.ts";

/** Links that may be read from one ring of records, before the search gives up. */
const MOST_LINKS = 20_000;

type Keyed = Extract<Ref, { key: string[] }>;
/** One link in the direction it is recorded. */
export interface Step { link: Link; subject: string; object: string }
interface Edge extends Step { near: string; far: Keyed & { id: string } }

export async function shortestPaths(ask: Asking, records: Records, links: readonly Link[], from: Found, to: Found, hops: number): Promise<{ paths: Step[][]; found: Map<string, Full> }> {
  const none = { paths: [], found: new Map<string, Full>() };
  if (from.id === to.id) return none;
  const sides = [from, to].map(({ id, family: { root }, key }) => ({ distance: new Map([[id, 0]]), ring: [{ root, key }] as Keyed[], radius: 0, back: new Map<string, Edge[]>() }));
  let meeting: string[] = [];
  while (!meeting.length) {
    const [near, far] = sides[0].ring.length <= sides[1].ring.length ? sides : [sides[1], sides[0]];
    if (!near.ring.length || near.radius + far.radius >= hops) return none;
    near.radius++;
    const reached = new Map<string, Keyed>();
    for (const edge of await around(ask, records, links, near.ring)) {
      const { id } = edge.far;
      if (!near.distance.has(id)) {
        near.distance.set(id, near.radius);
        reached.set(id, edge.far);
      }
      if (near.distance.get(id) === near.radius) near.back.set(id, [...near.back.get(id) ?? [], edge]);
    }
    near.ring = [...reached.values()];
    meeting = [...reached.keys()].filter(id => far.distance.has(id));
  }

  // From each record on any of the paths to the next ones, with the best evidence for each pair.
  const next = new Map<string, Map<string, Step>>();
  const text = ({ subject, link, object }: Step) => [subject, link.id, object].join(" ");
  for (const side of sides) {
    // A set can grow while it is gone through.
    const ways = new Set(meeting);
    for (const id of ways) {
      for (const edge of side.back.get(id) ?? []) {
        const [start, end] = side === sides[0] ? [edge.near, id] : [id, edge.near];
        const onward = next.get(start) ?? new Map<string, Step>(), known = onward.get(end);
        if (!known || text(edge) < text(known)) next.set(start, onward.set(end, edge));
        ways.add(edge.near);
      }
    }
  }
  // Only names decide between paths of one length, so everything on any of them has to be read.
  const found = await records.read(ask, [...next.keys(), to.id].map(id => records.parse(id)!));
  const inOrder = (ids: Iterable<string>) => [...ids].flatMap(id => found.get(id) ?? []).sort(byName).map(({ id }) => id);
  function* onward(id: string): Generator<Step[]> {
    if (id === to.id) return yield [];
    for (const end of inOrder(next.get(id)!.keys())) for (const rest of onward(end)) yield [next.get(id)!.get(end)!, ...rest];
  }
  const paths: Step[][] = [];
  // Any of these records may have been deleted meanwhile, also the first.
  for (const path of found.has(from.id) ? onward(from.id) : []) {
    // One more than anyone sees, so that the answer can say that there are others.
    if (paths.push(path) > LIMITS.paths) break;
  }
  return { paths, found };
}

/** Every link that starts from or leads to one of these records. */
async function around(ask: Asking, records: Records, links: readonly Link[], ring: readonly Keyed[]): Promise<Edge[]> {
  const parts = await Promise.all(links.flatMap(link => (["out", "in"] as const).map(async direction => {
    const { near, far } = ends(link, direction);
    const keys = ring.filter(({ root }) => root === near.root).map(({ key }) => key);
    if (!keys.length) return [];
    return (await pairsOf(ask, records, link, direction, keys)).map(([start, end]): Edge => {
      const [one, other] = [identify(near, start), identify(far, end)];
      return { link, near: one, far: { root: far.root, key: end, id: other }, ...(direction === "out" ? { subject: one, object: other } : { subject: other, object: one }) };
    });
  })));
  const edges = parts.flat();
  if (edges.length > MOST_LINKS) throw new Stopped("budget");
  return edges;
}

/** What one link leads to from some records: the keys on both sides. */
export async function pairsOf(ask: Asking, records: Records, link: Link, direction: "in" | "out", keys: string[][]): Promise<[string[], string[]][]> {
  const pairs = await (link.from.source === link.to.source ? pairsWithin : pairsAcross)(ask, records, link, direction, keys);
  if (pairs.length > MOST_LINKS) throw new Stopped("budget");
  return pairs;
}

async function pairsWithin(ask: Asking, records: Records, link: Link, direction: "in" | "out", keys: string[][]): Promise<[string[], string[]][]> {
  const { near, far } = ends(link, direction), kind = records.kindOf(near.source);
  const { tables, where } = tablesOf(link, kind, "JOIN");
  const [start, end] = direction === "out" ? ["a", "b"] : ["b", "a"];
  const rows = await ask.rows(near.source, sql`SELECT DISTINCT ${select([...texts(start, near.key, kind), ...texts(end, far.key, kind)])} FROM ${tables} WHERE ${all([where, holds(start, near.key, keys, kind)])} LIMIT ${MOST_LINKS + 1}`);
  return rows.map(row => [row.slice(0, near.key.length), row.slice(near.key.length)] as [string[], string[]]);
}

/** Goes from keys to the values beside them, through the joining table if there is one, and on to the keys on the other side. */
async function pairsAcross(ask: Asking, records: Records, link: Link, direction: "in" | "out", keys: string[][]): Promise<[string[], string[]][]> {
  const { near, far, own, other, through } = ends(link, direction);
  const read = (source: string) => (statement: Parameters<Asking["rows"]>[1]) => ask.rows(source, statement);
  const follow = async (from: Map<string, string[][]>, source: string, table: typeof near.table, where: typeof near.table, by: typeof own, wanted: typeof own) => {
    const next = await lookup(read(source), table, where, by, [...from.values()].flat(), wanted, records.kindOf(source), MOST_LINKS);
    return new Map([...from].map(([start, values]) => [start, values.flatMap(value => next.get(JSON.stringify(value)) ?? [])]));
  };
  let ways = new Map(keys.map(key => [JSON.stringify(key), [key]]));
  const anything = sql`1 = 1`;
  if (own !== near.key) ways = await follow(ways, near.source, near.table, anything, near.key, own);
  if (through) ways = await follow(ways, through.source, through.table, anything, through.near, through.far);
  ways = await follow(ways, far.source, far.table, isRecord(far, "t", records.kindOf(far.source)), other, far.key);
  return [...ways].flatMap(([start, found]) => [...new Map(found.map(key => [JSON.stringify(key), key])).values()].map((key): [string[], string[]] => [JSON.parse(start) as string[], key]));
}
