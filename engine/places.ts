import type { Outputs, Position } from "../contract/explorer.ts";
import { TYPE } from "../contract/release.ts";
import type { Budget } from "./run.ts";
import { ENTITY, type Scope } from "./scope.ts";

/** Positions are whole numbers of 0.00001 degrees, which is about a metre. */
export const UNIT = 1e5;
/** In place of a latitude: nothing is said about where the record is, or nothing that can be used. */
const NOWHERE = 2 ** 31 - 1, UNUSABLE = 2 ** 31 - 2;
const NUMBER = "([-+]?[\\d.]+(?:e[-+]?\\d+)?)";
const POINT = new RegExp(`^(?:<([^>]*)>)?\\s*POINT\\s*(?:Z|M|ZM)?\\s*\\(\\s*${NUMBER}\\s+${NUMBER}(?:\\s+${NUMBER}){0,2}\\s*\\)$`, "i");

/** Where each record is by itself, in two columns, and how many have a position. */
export interface Positions { latitude: Int32Array; longitude: Int32Array; count: number }

type Pair = [latitude: number, longitude: number];
const isSet = (latitude: number) => latitude < UNUSABLE;

/** The coordinates of a point. GeoSPARQL writes longitude first, except in the system that is defined the other way round. */
function readPoint(text: string): Pair | undefined {
  const [, system = "CRS84", x, y] = POINT.exec(text.trim()) ?? [];
  if (x === undefined) return undefined;
  if (/CRS84$/.test(system)) return [Number(y), Number(x)];
  return /EPSG\/0\/4326$/.test(system) ? [Number(x), Number(y)] : undefined;
}

/** Works out where every record is. One that states several different positions can't be trusted with any. */
export function positionsOf({ at }: Scope): Positions {
  const size = at.ids.length, latitude = new Int32Array(size).fill(NOWHERE), longitude = new Int32Array(size);
  const kinds = new Set(at.coordinates.values());
  const result = { latitude, longitude, count: 0 };
  // One of two halves says nothing. "Long" alone may be anything.
  if (!kinds.has("point") && !(kinds.has("latitude") && kinds.has("longitude"))) return result;
  const place = (item: number, pairs: Pair[]) => {
    const different = new Map(pairs.map(pair => [pair.join(), pair]));
    const [[lat, long]] = different.size === 1 ? [...different.values()] : [[NaN, NaN]];
    const usable = Math.abs(lat) <= 90 && Math.abs(long) <= 180;
    latitude[item] = usable ? Math.round(lat * UNIT) : UNUSABLE;
    longitude[item] = usable ? Math.round(long * UNIT) : 0;
  };
  /** The one number that all of them say, or none. */
  const agreed = (numbers: number[]) => numbers.length && numbers.every(one => one === numbers[0]) ? numbers[0] : NaN;
  for (let item = 0; item < size; item++) {
    if (at.category[item] !== ENTITY) continue;
    const pairs: Pair[] = [], latitudes: number[] = [], longitudes: number[] = [];
    for (let i = at.firstValue[item]; i < at.firstValue[item + 1]; i++) {
      const kind = at.coordinates.get(at.valuePredicate[i]), text = at.values[i];
      if (kind === "point") pairs.push(readPoint(text) ?? [NaN, NaN]);
      if (kind === "latitude" || kind === "longitude") (kind === "latitude" ? latitudes : longitudes).push(text.trim() ? Number(text) : NaN);
    }
    if (latitudes.length + longitudes.length) pairs.push([agreed(latitudes), agreed(longitudes)]);
    if (pairs.length) place(item, pairs);
  }
  // Some vocabularies give the coordinates to a record of their own, which the real one links to.
  const direct = latitude.slice(), found = new Map<number, Pair[]>();
  at.predicate.forEach((predicate, fact) => {
    const [subject, object] = [at.subject[fact], at.object[fact]];
    if (at.coordinates.get(predicate) !== "geometry" || direct[subject] !== NOWHERE || direct[object] === NOWHERE) return;
    const pair: Pair = isSet(direct[object]) ? [direct[object] / UNIT, longitude[object] / UNIT] : [NaN, NaN];
    found.set(subject, [...found.get(subject) ?? [], pair]);
  });
  for (const [item, pairs] of found) place(item, pairs);
  for (const one of latitude) if (isSet(one)) result.count++;
  return result;
}

interface Stop { owner: number; by: number }
const keyOf = (latitude: number, longitude: number) => (latitude + 90 * UNIT) * (360 * UNIT + 1) + longitude + 180 * UNIT;

/** Where one record is shown: at its own position, or else at those of the records it links to. */
function stopsOf(scope: Scope, { latitude, longitude }: Positions, record: number, budget: Budget): Map<number, Stop[]> {
  const { at } = scope;
  const stops = new Map<number, Stop[]>();
  if (isSet(latitude[record])) stops.set(keyOf(latitude[record], longitude[record]), [{ owner: record, by: -1 }]);
  if (latitude[record] !== NOWHERE) return stops;
  const isType = scope.find(TYPE);
  for (let i = at.firstEdge[record]; i < at.firstEdge[record + 1]; i++) {
    budget.spend();
    const fact = at.edges[i] >>> 1, owner = at.object[fact];
    if (at.edges[i] & 1 || at.predicate[fact] === isType || !isSet(latitude[owner])) continue;
    const key = keyOf(latitude[owner], longitude[owner]), stop = { owner, by: at.predicate[fact] };
    const known = stops.get(key);
    if (known) known.push(stop);
    else stops.set(key, [stop]);
  }
  return stops;
}

/** Records that `places` shows at one position. */
export function membersAt(scope: Scope, positions: Positions, { latitude, longitude }: Position, matches: Iterable<{ item: number; counts: number[] }>, budget: Budget) {
  const wanted = keyOf(Math.round(latitude * UNIT), Math.round(longitude * UNIT));
  return [...matches].filter(({ item }) => stopsOf(scope, positions, item, budget).has(wanted));
}

/** Gathers records by where they are. `named` keeps which ones, for a request that lists them. */
export function places(scope: Scope, positions: Positions, records: Iterable<number>, named: boolean, budget: Budget) {
  const { at } = scope;
  const groups = new Map<number, { first: number; of: number; count: number; linked: number; owners: Set<number>; by: Set<number>; ids: number[] }>();
  const counts = { own: 0, linked: 0, unusable: 0, missing: 0, repeated: 0 };
  const earlier = (one: number, other: number) => at.rank[one] < at.rank[other] ? one : other;
  for (const record of records) {
    budget.spend();
    const stops = stopsOf(scope, positions, record, budget);
    const said = positions.latitude[record];
    counts[isSet(said) ? "own" : said === UNUSABLE ? "unusable" : stops.size ? "linked" : "missing"]++;
    if (stops.size > 1) counts.repeated++;
    for (const [key, found] of stops) {
      let group = groups.get(key);
      if (!group) groups.set(key, group = { first: record, of: found[0].owner, count: 0, linked: 0, owners: new Set(), by: new Set(), ids: [] });
      group.count++;
      if (!isSet(said)) group.linked++;
      group.first = earlier(group.first, record);
      if (named) group.ids.push(record);
      for (const { owner, by } of found) {
        group.of = earlier(group.of, owner);
        group.owners.add(owner);
        if (by >= 0) group.by.add(by);
      }
    }
  }
  const rows = [...groups.values()].sort((a, b) => b.count - a.count || at.rank[a.of] - at.rank[b.of] || at.rank[a.first] - at.rank[b.first]);
  return {
    count: rows.length,
    page: (from: number, to: number): Outputs["places"] => ({
      places: rows.slice(from, to).map(({ first, of, count, linked, owners, by, ids }) => ({
        latitude: positions.latitude[of] / UNIT, longitude: positions.longitude[of] / UNIT, of: scope.item(of), owners: owners.size, count,
        first: scope.item(first), linked, by: [...by].map(one => scope.item(one)), ...(named ? { ids: ids.map(one => at.ids[one]) } : {}),
      })),
      ...counts,
    }),
  };
}
