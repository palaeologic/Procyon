/** Finds out where records are: at coordinates of their own, or at those of a record they link to. */
import { LIMITS, type Outputs, type Position } from "../../contract/explorer.ts";
import { coordinateOf } from "../../engine/load.ts";
import { UNIT } from "../../engine/places.ts";
import { Stopped } from "../../engine/run.ts";
import { sortKey } from "../../engine/text.ts";
import { concat, degrees, inOrder } from "./dialect.ts";
import { not, number, type Family, type Guard } from "./family.ts";
import { step, type Conditions } from "./links.ts";
import type { Attribute, Class, Link, Model } from "./mapping.ts";
import { pairsOf } from "./paths.ts";
import { at, select } from "./query.ts";
import type { Asking, Records, Selection } from "./records.ts";
import { all, any, join, NOTHING, sql, type Sql } from "./statement.ts";
import { asText, identify, nameless, SEPARATOR, type Ref } from "./values.ts";

interface Held { one: Class; attribute: Attribute }
/** What a record states about where it is. The numbers are only there if both can be used. */
interface Stated { said: Sql; latitude: Sql; longitude: Sql; isSet: Sql }

type Spot = [latitude: number, longitude: number];
interface Named { id: string; ref: Ref; order: string }
/** A record, whether it states coordinates, and where they put it. */
interface Standing extends Named { said: boolean; spot?: Spot }
interface Stop { owner: Standing; link?: Link }
/** One place, with the first by name of those that it belongs to and of those that are shown there. */
export interface Place { spot: Spot; of: Named; owners: number; count: number; first: Named; linked: number; by: Link[]; ids?: string[] }
export type Placed = Omit<Outputs["places"], "places"> & { places: Place[] };

/** Keys in one statement, so that there is room for all of them. */
const AT_ONCE = 5000;

export class Whereabouts {
  private readonly coordinates = new Map<Class, { latitude: Held[]; longitude: Held[] }>();

  constructor({ classes }: Model, private readonly records: Records, private readonly links: ReadonlyMap<string, Link>, private readonly guard: Guard) {
    const found = classes.flatMap(one => one.attributes.map(attribute => ({ one, attribute, kind: coordinateOf("", attribute.label) })));
    // One of two halves says nothing. "Long" alone may be anything.
    if (!["latitude", "longitude"].every(kind => found.some(one => one.kind === kind))) return;
    for (const { kind, ...held } of found) {
      if (kind !== "latitude" && kind !== "longitude") continue;
      const known = this.coordinates.get(held.one.root) ?? { latitude: [], longitude: [] };
      known[kind].push(held);
      this.coordinates.set(held.one.root, known);
    }
  }

  /** How many records have a position of their own. Undefined when counting takes too long. */
  async count(ask: Asking): Promise<number | undefined> {
    const counts = await Promise.all([...this.coordinates.keys()].map(root => {
      const family = this.records.of(root);
      return ask.count(root.source, sql`SELECT count(*) FROM ${family.from} WHERE ${all([family.is(root), this.stated(family)!.isSet])}`);
    }));
    return counts.reduce<number | undefined>((sum, count) => sum === undefined || count === undefined ? undefined : sum + count, 0);
  }

  /** Whether a record is shown at one position. */
  async isAt(conditions: Conditions, near: Family, { latitude, longitude }: Position): Promise<Sql> {
    const wanted = [latitude, longitude].map(degrees => number(Math.round(degrees * UNIT)));
    const isHere = (family: Family) => {
      const own = this.stated(family);
      return own ? all([sql`${own.latitude} = ${wanted[0]}`, sql`${own.longitude} = ${wanted[1]}`]) : NOTHING;
    };
    const linked = await Promise.all(this.leads(near).map(async ({ id }) => (await conditions.along(near, { predicate: id, direction: "out" }, far => Promise.resolve(isHere(far)))).some));
    return any([isHere(near), all([not(this.stated(near)?.said ?? NOTHING), any(linked)])]);
  }

  /** Places of named records, which are shown one by one. */
  async named(ask: Asking, selections: Selection[]): Promise<Placed> {
    return gather((await Promise.all(selections.map(one => this.each(ask, one, LIMITS.maxPage)))).flatMap(found => found!), true);
  }

  /** Places of any number of records. Up to `most` are looked at one by one, and more than that are grouped by the database. */
  async all(ask: Asking, selection: Selection, most: number): Promise<Placed> {
    const found = await this.each(ask, selection, most);
    return found ? gather(found, false) : this.grouped(ask, selection);
  }

  private stated(family: Family): Stated | undefined {
    const known = this.coordinates.get(family.root), { kind } = family;
    if (!known) return undefined;
    const said: Sql[] = [];
    const [latitude, longitude] = ([["latitude", 90], ["longitude", 180]] as const).map(([side, most]) => {
      const values = known[side].map(({ one, attribute: { column } }) => {
        const text = family.text(one, column), shown = this.guard.shown(text, kind);
        said.push(shown);
        return { shown, degrees: sql`CASE WHEN ${shown} THEN ${degrees(text, most, kind)} END` };
      });
      if (values.length < 2) return values[0]?.degrees ?? sql`NULLIF(1, 1)`;
      // Those that differ can't be trusted.
      const first = sql`COALESCE(${join(values.map(one => one.degrees), ", ")})`;
      return sql`CASE WHEN ${all(values.map(({ shown, degrees }) => any([not(shown), sql`${degrees} = ${first}`])))} THEN ${first} END`;
    });
    return { said: any(said), latitude, longitude, isSet: all([latitude, longitude].map(one => sql`${one} IS NOT NULL`)) };
  }

  /** Links from such records to others that can have a position. */
  private leads = ({ root }: Family) => [...this.links.values()].filter(({ from, to }) => from.root === root && this.coordinates.has(to.root));

  /** Reads some records with what they say about where they are. */
  private async read(ask: Asking, family: Family, where: Sql, most?: number): Promise<Standing[]> {
    const { root, kind } = family, own = this.stated(family), title = root.name && family.text(root, root.name);
    const columns = [...family.keys(), title ?? asText(sql`NULL`, { type: "uuid" }, kind), sql`CASE WHEN ${own?.said ?? NOTHING} THEN 1 ELSE 0 END`, own?.latitude ?? sql`NULLIF(1, 1)`, own?.longitude ?? sql`NULLIF(1, 1)`];
    const rows = await ask.rows(root.source, sql`SELECT ${select(columns)} FROM ${family.from} WHERE ${where}${most === undefined ? sql`` : sql` LIMIT ${most + 1}`}`);
    return rows.map(row => {
      const key = row.slice(0, root.key.length) as string[], [name, said, latitude, longitude] = row.slice(root.key.length);
      const isSet = latitude !== null && longitude !== null;
      return { ...this.called(root, key, name), said: !!Number(said), ...(isSet ? { spot: [Number(latitude), Number(longitude)] } : {}) };
    });
  }

  private called = (root: Class, key: string[], name: unknown): Named => ({ id: identify(root, key), ref: { root, key }, order: sortKey(this.guard.visible(name) ?? nameless(root, key)) });

  /** Records with the places that they stand at. Undefined when there are more than `most`. */
  private async each(ask: Asking, { family, where }: Selection, most: number): Promise<{ record: Standing; stops: Stop[] }[] | undefined> {
    const records = await this.read(ask, family, where, most);
    if (records.length > most) return undefined;
    const found = records.map(record => ({ record, stops: record.spot ? [{ owner: record }] : [] as Stop[] }));
    const nowhere = new Map(found.filter(({ record }) => !record.said).map(one => [one.record.id, one]));
    if (!nowhere.size) return found;
    const keys = [...nowhere.values()].map(({ record: { ref } }) => (ref as { key: string[] }).key);
    await Promise.all(this.leads(family).map(async link => {
      const pairs = await pairsOf(ask, this.records, link, "out", keys), far = this.records.of(link.to);
      const wanted = [...new Map(pairs.map(([, key]) => [identify(far.root, key), { root: far.root, key }])).values()];
      const parts = Array.from({ length: Math.ceil(wanted.length / AT_ONCE) }, (_, i) => wanted.slice(i * AT_ONCE, (i + 1) * AT_ONCE));
      const owners = new Map((await Promise.all(parts.map(part => this.read(ask, far, all([far.is(far.root), far.has(...part)]))))).flat().map(owner => [owner.id, owner]));
      for (const [from, to] of pairs) {
        const owner = owners.get(identify(far.root, to));
        if (owner?.spot) nowhere.get(identify(family.root, from))?.stops.push({ owner, link });
      }
    }));
    return found;
  }

  /** The same, worked out in the database. The first by name is then the first in its own order. */
  private async grouped(ask: Asking, { family, where }: Selection): Promise<Placed> {
    const { root, kind } = family, { source } = root, own = this.stated(family), leads = this.leads(family);
    // Too many values would have to travel.
    if (leads.some(({ to }) => to.source !== source)) throw new Stopped("budget");
    const steps = leads.map((link, i) => step(this.records, link, "out", family, i + 1)), isSingle = steps.length < 2 && steps.every(one => one.isSingle);
    const record = root.key.length > 1 ? family.whole() : at(family.place(root), root.key[0]);
    /** Name and key as one text, with what has no name at the end. */
    const called = (one: Family) => inOrder(concat([one.name ? sql`CASE WHEN ${this.guard.shown(one.name, kind)} THEN ${concat([sql`'0'`, sql`lower(${one.name})`], kind)} ELSE '1' END` : sql`'1'`, ...one.keys().flatMap(key => [sql`${SEPARATOR}`, key])], kind), kind);
    // The number of the link stands behind the name of an owner, to say what kind of record it is.
    const stop = (owner: Family, { latitude, longitude }: Stated, link: number) => sql`${record} AS record, ${latitude} AS latitude, ${longitude} AS longitude, ${owner.whole()} AS owner,
      ${inOrder(concat([called(owner), sql`${SEPARATOR + link}`], kind), kind)} AS owned, ${called(family)} AS title, ${number(link)} AS link`;
    const parts = [
      ...own ? [sql`SELECT ${stop(family, own, -1)} FROM ${family.from} WHERE ${all([where, own.isSet])}`] : [],
      ...steps.map(({ tables, on, far }, i) => {
        const there = this.stated(far)!;
        return sql`SELECT ${stop(far, there, i)} FROM ${family.from} JOIN ${tables} ON ${on} WHERE ${all([where, there.isSet, ...own ? [not(own.said)] : []])}`;
      }),
    ];
    const count = (one: Sql) => isSingle ? sql`count(${one})` : sql`count(DISTINCT ${one})`;
    const [all_, rows, several] = await Promise.all([
      ask.rows(source, sql`SELECT count(*), sum(CASE WHEN ${own?.said ?? NOTHING} THEN 1 ELSE 0 END), sum(CASE WHEN ${own?.isSet ?? NOTHING} THEN 1 ELSE 0 END) FROM ${family.from} WHERE ${where}`),
      !parts.length ? [] : ask.rows(source, sql`SELECT ${join([sql`latitude`, sql`longitude`, count(sql`record`), count(sql`CASE WHEN link >= 0 THEN record END`), sql`count(DISTINCT owner)`, sql`min(owned)`, sql`min(title)`,
        ...leads.map((_, i) => sql`max(CASE WHEN link = ${number(i)} THEN 1 ELSE 0 END)`)], ", ")} FROM (${join(parts, " UNION ALL ")}) AS stops GROUP BY latitude, longitude LIMIT ${LIMITS.groups + 1}`),
      isSingle || !parts.length ? undefined : ask.rows(source, sql`SELECT sum(CASE WHEN way >= 0 THEN 1 ELSE 0 END), sum(CASE WHEN south < north OR west < east THEN 1 ELSE 0 END) FROM (SELECT min(link) AS way, min(latitude) AS south, max(latitude) AS north, min(longitude) AS west, max(longitude) AS east FROM (${join(parts, " UNION ALL ")}) AS stops GROUP BY record) AS every`),
    ]);
    if (rows.length > LIMITS.groups) throw new Stopped("budget");
    const read = (text: unknown, one: Class): Named => {
      const words = String(text).split(SEPARATOR), key = words.slice(-one.key.length);
      return { id: identify(one, key), ref: { root: one, key }, order: String(text) };
    };
    const places = rows.map(([latitude, longitude, count, linked, owners, owned, title, ...ways]): Place => {
      const end = String(owned).lastIndexOf(SEPARATOR), name = String(owned).slice(0, end), link = Number(String(owned).slice(end + 1));
      return {
        spot: [Number(latitude), Number(longitude)], of: read(name, leads[link]?.to.root ?? root), owners: Number(owners), count: Number(count), first: read(title, root), linked: Number(linked),
        by: leads.filter((_, i) => Number(ways[i])),
      };
    }).sort(byCount);
    const [total, said, isSet] = all_[0].map(Number), linked = several ? Number(several[0][0]) : places.reduce((sum, place) => sum + place.linked, 0);
    return { places, own: isSet, linked, unusable: said - isSet, missing: total - said - linked, repeated: several ? Number(several[0][1]) : 0 };
  }
}

const byName = (a: Named, b: Named) => a.order < b.order ? -1 : a.order > b.order ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
const byCount = (a: Place, b: Place) => b.count - a.count || byName(a.of, b.of) || byName(a.first, b.first);

/** Puts records together that stand at one place, as for released data. */
function gather(found: { record: Standing; stops: Stop[] }[], isNamed: boolean): Placed {
  const groups = new Map<string, { spot: Spot; first: Named; of: Named; count: number; linked: number; owners: Set<string>; by: Set<Link>; ids: string[] }>();
  const counts = { own: 0, linked: 0, unusable: 0, missing: 0, repeated: 0 };
  const inOrder = (a: Stop, b: Stop) => a.link && b.link ? byName({ ...a.owner, id: a.link.id, order: sortKey(a.link.label) }, { ...b.owner, id: b.link.id, order: sortKey(b.link.label) }) || byName(a.owner, b.owner) : 0;
  for (const { record, stops } of found.sort((a, b) => byName(a.record, b.record))) {
    const seen = new Map<string, Stop[]>();
    for (const stop of stops.sort(inOrder)) if (!seen.get(stop.owner.spot!.join())?.push(stop)) seen.set(stop.owner.spot!.join(), [stop]);
    counts[record.spot ? "own" : record.said ? "unusable" : seen.size ? "linked" : "missing"]++;
    if (seen.size > 1) counts.repeated++;
    for (const [key, there] of seen) {
      let group = groups.get(key);
      if (!group) groups.set(key, group = { spot: there[0].owner.spot!, first: record, of: there[0].owner, count: 0, linked: 0, owners: new Set(), by: new Set(), ids: [] });
      group.count++;
      if (!record.spot) group.linked++;
      group.ids.push(record.id);
      for (const { owner, link } of there) {
        if (byName(owner, group.of) < 0) group.of = owner;
        group.owners.add(owner.id);
        if (link) group.by.add(link);
      }
    }
  }
  const places = [...groups.values()].map(({ owners, by, ids, ...group }): Place => ({ ...group, owners: owners.size, by: [...by], ...(isNamed ? { ids } : {}) }));
  return { places: places.sort(byCount), ...counts };
}
