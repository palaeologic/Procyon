/** Finds out where records are: at coordinates of their own, or at those of a record they link to. */
import { LIMITS, type Outputs, type Position } from "../../contract/explorer.ts";
import { coordinateOf } from "../../engine/load.ts";
import { UNIT } from "../../engine/places.ts";
import { Stopped } from "../../engine/run.ts";
import { sortKey } from "../../engine/text.ts";
import { concat, degrees, inOrder } from "./dialect.ts";
import { not, number, type Family, type Guard } from "./family.ts";
import { bracketed, step, type Conditions, type Step } from "./links.ts";
import type { Attribute, Class, Link, Model } from "./mapping.ts";
import { pairsOf } from "./paths.ts";
import { at, select } from "./query.ts";
import type { Asking, Records, Selection } from "./records.ts";
import { all, any, join, name, NOTHING, sql, type Sql } from "./statement.ts";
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
  async all(ask: Asking, selection: Selection, most: number, mayBeNameless: (family: Family) => Promise<boolean>): Promise<Placed> {
    const found = await this.each(ask, selection, most);
    return found ? gather(found, false) : this.grouped(ask, selection, mayBeNameless);
  }

  private stated(family: Family): Stated | undefined {
    const known = this.coordinates.get(family.root), { kind } = family;
    if (!known) return undefined;
    const said: Sql[] = [];
    const [latitude, longitude] = ([["latitude", 90], ["longitude", 180]] as const).map(([side, most]) => {
      const values = known[side].map(({ one, attribute: { column } }) => {
        const text = family.text(one, column), shown = this.guard.shown(text, kind, column.type);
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
      return { ...this.nameOf(root, key, name), said: !!Number(said), ...(isSet ? { spot: [Number(latitude), Number(longitude)] } : {}) };
    });
  }

  private nameOf = (root: Class, key: string[], name: unknown): Named => ({ id: identify(root, key), ref: { root, key }, order: sortKey(this.guard.visible(name) ?? nameless(root, key)) });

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
  private async grouped(ask: Asking, { family, where }: Selection, mayBeNameless: (family: Family) => Promise<boolean>): Promise<Placed> {
    const { root } = family, { source } = root, own = this.stated(family), leads = this.leads(family);
    // Too many values would have to travel.
    if (leads.some(({ to }) => to.source !== source)) throw new Stopped("budget");
    const steps = leads.map((link, i) => step(this.records, link, "out", family, i + 1)), isSingle = steps.length < 2 && steps.every(one => one.isSingle);
    const nowhere = all([where, ...own ? [not(own.said)] : []]), title = this.called(family, await mayBeNameless(family));
    const [stated, ...linked] = await Promise.all([
      ask.rows(source, own ? sql`SELECT said, latitude, longitude, count(*), min(title) FROM (SELECT CASE WHEN ${own.said} THEN 1 ELSE 0 END AS said, ${own.latitude} AS latitude, ${own.longitude} AS longitude, ${title} AS title FROM ${family.from} WHERE ${where}) AS every GROUP BY 1, 2, 3 LIMIT ${LIMITS.groups + 1}`
        : sql`SELECT 0, NULL, NULL, count(*), NULL FROM ${family.from} WHERE ${where}`),
      // Each owner is looked at once, however many records link to it.
      ...steps.map(({ tables, on, far }) => {
        const there = this.stated(far)!, keys = far.root.key.map((column, i) => ({ found: at(far.place(far.root), column), name: name("k" + i) }));
        const found = sql`SELECT ${join(keys.map(one => sql`${one.found} AS ${one.name}`), ", ")}, count(*) AS records, min(${title}) AS title FROM ${family.from} JOIN ${tables} ON ${on} WHERE ${nowhere} GROUP BY ${join(keys.map(one => one.found), ", ")}`;
        return ask.rows(source, sql`SELECT ${there.latitude}, ${there.longitude}, records, title, ${this.called(far, true)} FROM (${found}) AS found JOIN ${bracketed(far.from, far.members.length > 1)} ON ${all(keys.map(one => sql`${one.found} = found.${one.name}`))} WHERE ${there.isSet} LIMIT ${LIMITS.groups + 1}`);
      }),
    ]);
    const several = isSingle ? undefined : await this.several(ask, family, steps, nowhere);
    if ([stated, ...linked].some(rows => rows.length > LIMITS.groups)) throw new Stopped("budget");

    const places = new Map<string, Place>(), counts = { own: 0, linked: 0, unusable: 0, missing: 0, repeated: several?.repeated ?? 0 };
    const add = (latitude: unknown, longitude: unknown, count: number, first: Named, of: Named, link?: Link) => {
      const spot: Spot = [Number(latitude), Number(longitude)], known = places.get(spot.join());
      if (!known) return void places.set(spot.join(), { spot, of, owners: link ? 1 : count, count, first, linked: link ? count : 0, by: link ? [link] : [] });
      known.count += count;
      if (byName(first, known.first) < 0) known.first = first;
      if (byName(of, known.of) < 0) known.of = of;
      if (!link) return;
      known.owners++;
      known.linked += count;
      if (!known.by.includes(link)) known.by.push(link);
    };
    for (const [said, latitude, longitude, records, title] of stated) {
      const count = Number(records);
      if (!Number(said)) counts.missing += count;
      else if (latitude === null || longitude === null) counts.unusable += count;
      else add(latitude, longitude, count, nameIn(title, root), nameIn(title, root));
    }
    linked.forEach((rows, i) => { for (const [latitude, longitude, records, title, owner] of rows) add(latitude, longitude, Number(records), nameIn(title, root), nameIn(owner, leads[i].to.root), leads[i]); });
    // A record that several ways lead to is counted once.
    for (const [spot, count] of several?.counts ?? []) {
      const place = places.get(spot)!;
      place.count += count - place.linked;
      place.linked = count;
    }
    const found = [...places.values()].sort(byCount);
    counts.own = found.reduce((sum, { count, linked }) => sum + count - linked, 0);
    counts.linked = several?.linked ?? found.reduce((sum, { linked }) => sum + linked, 0);
    counts.missing -= counts.linked;
    return { places: found, ...counts };
  }

  /** How many records link to each place, however many ways lead there, and how many link to more than one. */
  private async several(ask: Asking, family: Family, steps: Step[], where: Sql) {
    const { root } = family, record = root.key.length > 1 ? family.whole() : at(family.place(root), root.key[0]);
    const stops = join(steps.map(({ tables, on, far }) => {
      const there = this.stated(far)!;
      return sql`SELECT ${record} AS record, ${there.latitude} AS latitude, ${there.longitude} AS longitude FROM ${family.from} JOIN ${tables} ON ${on} WHERE ${all([where, there.isSet])}`;
    }), " UNION ALL ");
    const [rows, [[linked, repeated]]] = await Promise.all([
      ask.rows(root.source, sql`SELECT latitude, longitude, count(DISTINCT record) FROM (${stops}) AS stops GROUP BY latitude, longitude`),
      ask.rows(root.source, sql`SELECT count(*), sum(CASE WHEN south < north OR west < east THEN 1 ELSE 0 END) FROM (SELECT min(latitude) AS south, max(latitude) AS north, min(longitude) AS west, max(longitude) AS east FROM (${stops}) AS stops GROUP BY record) AS every`),
    ]);
    return { counts: new Map(rows.map(([latitude, longitude, count]) => [[latitude, longitude].map(Number).join(), Number(count)])), linked: Number(linked), repeated: Number(repeated ?? 0) };
  }

  /** Name and key of a record as one text to be put in order. What has no name comes at the end, so that its place gives nothing away. */
  private called(family: Family, mayBeNameless: boolean): Sql {
    const { kind, name: title } = family, named = title && concat([sql`'0'`, sql`lower(${title})`], kind);
    const start = !named ? sql`'1'` : mayBeNameless ? sql`CASE WHEN ${this.guard.shown(title, kind)} THEN ${named} ELSE '1' END` : named;
    return inOrder(concat([start, ...family.keys().flatMap(key => [sql`${SEPARATOR}`, key])], kind), kind);
  }
}

/** The record that such a text is about. */
function nameIn(text: unknown, root: Class): Named {
  const key = String(text).split(SEPARATOR).slice(-root.key.length);
  return { id: identify(root, key), ref: { root, key }, order: String(text) };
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
