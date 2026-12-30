/** Counts records in groups inside the database. What a group is, and how its numbers are read, is the same as for released data. */
import { LIMITS, type Grouping, type Hop, type Totals, type Within } from "../../contract/explorer.ts";
import { Stopped } from "../../engine/run.ts";
import { sortKey } from "../../engine/text.ts";
import { bySize, plain, read, sized, Tally, withAverage, type Holds, type Sized } from "../../engine/totals.ts";
import type { Row } from "./connect.ts";
import { inOrder, isDated, numbers, reading, stated } from "./dialect.ts";
import { not, number, type Family, type Guard } from "./family.ts";
import { bracketed, ends, step, type Conditions, type Step } from "./links.ts";
import type { Attribute, Class, Link } from "./mapping.ts";
import { pairsOf } from "./paths.ts";
import { at } from "./query.ts";
import type { Asking, Full, Records, Selection } from "./records.ts";
import { all, any, join, name, NOTHING, sql, type Kind, type Sql } from "./statement.ts";
import { asText, identify, literal, nameless, type Ref } from "./values.ts";

/** What the records of a group share. Classes and records are named by their identifier, and know their place in the order of names. */
export type Key = { none: "missing" | "unreadable" } | { id: string; ref?: Ref; order: string } | { value: string; size: Sized };
export interface Group { key: Key[]; totals: Totals }
export interface Grouped { whole: Totals; groups: Group[]; repeated: number }

const NO_TEXT = (kind: Kind) => asText(sql`NULL`, { type: "uuid" }, kind);
type Keyed = Extract<Ref, { key: string[] }> & { id: string };
type Named = ReadonlyMap<string, { one: Class; attribute: Attribute }>;
const LENGTHS = { year: 4, month: 7, day: 10 };
/** In place of a date that isn't one. No value consists of this. */
const UNREADABLE = "\u001f";

/** Where a grouping looks, once its links are followed. Without a `last` record they lead nowhere. */
interface Way { steps: Step[]; last?: Family }

export class Groupings {
  private joined = 0;

  constructor(private readonly records: Records, private readonly links: ReadonlyMap<string, Link>, private readonly attributes: Named, private readonly guard: Guard) {}

  /** Numbers about all records of a selection, and about each group of them. At most `most` records can have groups in another database. */
  async count(ask: Asking, selection: Selection, by: readonly Grouping[], of: string | undefined, holds: Holds | undefined, most: number): Promise<Grouped> {
    const across = ({ predicate }: Hop) => { const link = this.links.get(predicate); return !!link && link.from.source !== link.to.source; };
    if (by.some(({ along }) => along?.some(across))) return this.walked(ask, selection, by, of, holds, most);
    const { family, where } = selection, { source } = family.root, measured = of === undefined || !holds ? undefined : this.measure(family, of, holds);
    const whole = ask.rows(source, sql`SELECT count(*), ${measured?.total ?? sql`NULL`} FROM (SELECT ${measured ? join([sql`${measured.said} AS said`, sql`${measured.reading} AS reading`], ", ") : number(1)} FROM ${family.from} WHERE ${where}) AS every`);
    if (!by.length) return { whole: totalsOf((await whole)[0], holds), groups: [], repeated: 0 };

    const shared = sharedHops(by), start = this.follow(family, by[0].along?.slice(0, shared) ?? []);
    const ways = by.map(({ along = [] }) => start.last ? this.follow(start.last, along.slice(shared)) : { steps: [] });
    const keys = by.map((one, i) => this.keyOf(one, ways[i].last));
    const columns = keys.flatMap(({ columns }) => columns), titles = keys.map(({ title }) => title ?? NO_TEXT(family.kind));
    const isSingle = [start, ...ways].every(({ steps }) => steps.every(step => step.isSingle));
    const about = measured ? [measured.said, measured.reading] : [];
    const named = (parts: readonly Sql[], names: readonly string[]) => join(parts.map((part, i) => sql`${part} AS ${name(names[i])}`), ", ");
    const beside = [...titles, ...about], groupNames = columns.map((_, i) => "g" + i), besideNames = [...titles.map((_, i) => "title" + i), ...about.map((_, i) => ["said", "reading"][i])];
    let rows: Sql;
    if (isSingle) {
      const joins = [start, ...ways].flatMap(({ steps }) => steps).map(({ tables, on }) => sql` LEFT JOIN ${tables} ON ${on}`);
      rows = sql`SELECT ${named([...columns, ...beside], [...groupNames, ...besideNames])}, 0 AS again FROM ${join([family.from, ...joins], "")} WHERE ${where}`;
    } else {
      // Several ways can lead from a record to one group, where it counts once.
      const own = family.root.key.map(column => at(family.place(family.root), column)), ownNames = own.map((_, i) => "r" + i);
      const inner = ways.flatMap((way, i) => way.steps.length ? [sql` LEFT JOIN ${bracketed(chained(way.steps), way.steps.length > 1)} ON ${all([way.steps[0].on, keys[i].isThere])}`] : []);
      const tables = start.steps.length ? sql`${family.from} LEFT JOIN ${bracketed(join([chained(start.steps), ...inner], ""), start.steps.length + inner.length > 1)} ON ${start.steps[0].on}` : join([family.from, ...inner], "");
      const found = sql`CASE WHEN ${any(columns.map(column => sql`${column} IS NOT NULL`))} THEN 1 ELSE 0 END`;
      const record = join(ownNames.map(one => name(one)), ", ");
      const each = sql`SELECT DISTINCT ${named([...own, ...columns, ...beside, found], [...ownNames, ...groupNames, ...besideNames, "found"])} FROM ${tables} WHERE ${where}`;
      const numbered = sql`SELECT one.*, sum(found) OVER (PARTITION BY ${record}) AS places, row_number() OVER (PARTITION BY ${record} ORDER BY found DESC) AS turn FROM (${each}) AS one`;
      // Nothing recorded is a group only for a record that has no other.
      rows = sql`SELECT ${join([...groupNames, ...besideNames].map(one => name(one)), ", ")}, CASE WHEN places > 1 AND turn = 1 THEN 1 ELSE 0 END AS again FROM (${numbered}) AS every WHERE found = 1 OR places = 0`;
    }
    const positions = join(columns.map((_, i) => number(i + 1)), ", ");
    // Each record of a group has the same title, so any of them will do.
    const shown = [...groupNames.map(one => name(one)), ...titles.map((_, i) => sql`min(${name("title" + i)})`), sql`sum(again)`, sql`count(*)`, measured?.total ?? sql`NULL`];
    const found = await ask.rows(source, sql`SELECT ${join(shown, ", ")} FROM (${rows}) AS every GROUP BY ${positions} LIMIT ${LIMITS.groups + 1}`);
    if (found.length > LIMITS.groups) throw new Stopped("budget");
    const groups = found.map((row): Group => {
      let from = 0;
      const key = keys.map(({ columns: own, read }, i) => read(row.slice(from, from += own.length).map(cell => cell === null ? null : String(cell)), row[columns.length + i]));
      return { key, totals: totalsOf(row.slice(-2), holds) };
    });
    return { whole: totalsOf((await whole)[0], holds), groups, repeated: found.reduce((sum, row) => sum + Number(row.at(-3)), 0) };
  }

  /**
   * The same for groups in another database. No statement can follow a link that leads there, so
   * each record is looked at by itself, and there can only be so many.
   */
  private async walked(ask: Asking, selection: Selection, by: readonly Grouping[], of: string | undefined, holds: Holds | undefined, most: number): Promise<Grouped> {
    const found = await this.records.some(ask, [selection], most + 1);
    if (found.length > most) throw new Stopped("budget");
    const records = found.map(({ id, family: { root }, key }): Keyed => ({ id, root, key })), shared = sharedHops(by);
    const stated = await this.records.readMany(ask, of === undefined ? [] : records), starts = await this.walk(ask, records, by[0].along?.slice(0, shared) ?? []);
    const keys = await Promise.all(by.map(async (one): Promise<Map<string, Key[]>> => {
      const ways = await this.walk(ask, distinct([...starts.values()].flat()), one.along?.slice(shared) ?? []);
      const ends = await this.records.readMany(ask, distinct([...ways.values()].flat()));
      return new Map([...ways].map(([id, last]) => [id, last.flatMap(({ id }) => this.keysOf(one, ends.get(id)))]));
    }));

    const whole = new Tally(), groups = new Map<string, { key: Key[]; tally: Tally }>(), nothing = by.map((): Key => ({ none: "missing" }));
    let repeated = 0;
    for (const { id } of records) {
      const readings = of === undefined ? [] : this.valuesOf(stated.get(id), of).map(text => read(text, holds!));
      whole.add(readings);
      const own = new Map<string, Key[]>();
      for (const start of starts.get(id)!) {
        const [one, other = [undefined]] = keys.map(found => found.get(start.id)?.length ? found.get(start.id)! : nothing.slice(0, 1));
        for (const a of one) for (const b of other) own.set(nameOf(b ? [a, b] : [a]), b ? [a, b] : [a]);
      }
      // Nothing recorded is a group only for a record that has no other.
      if (!own.size) own.set(nameOf(nothing), nothing);
      else if (own.size > 1) own.delete(nameOf(nothing));
      if (own.size > 1) repeated++;
      for (const [name, key] of own) {
        if (!groups.has(name)) groups.set(name, { key, tally: new Tally() });
        groups.get(name)!.tally.add(readings);
      }
    }
    return { whole: whole.result(holds), groups: [...groups.values()].map(({ key, tally }) => ({ key, totals: tally.result(holds) })), repeated };
  }

  /** Follows links from some records to the ones at the end, each once, through any database. */
  private async walk(ask: Asking, from: readonly Keyed[], hops: readonly Hop[]): Promise<Map<string, Keyed[]>> {
    let ways = new Map(from.map(one => [one.id, [one]]));
    for (const { predicate, direction } of hops) {
      const link = this.links.get(predicate);
      if (!link && !this.attributes.has(predicate)) throw new Stopped("not-found");
      const { near, far } = link ? ends(link, direction) : {}, next = new Map<string, Keyed[]>();
      const keys = distinct([...ways.values()].flat()).filter(({ root }) => root === near?.root).map(({ key }) => key);
      for (const [start, end] of link && keys.length ? await pairsOf(ask, this.records, link, direction, keys) : []) {
        const id = identify(near!, start), one = { id: identify(far!, end), root: far!.root, key: end };
        if (!next.get(id)?.push(one)) next.set(id, [one]);
      }
      ways = new Map([...ways].map(([id, last]) => [id, distinct(last.flatMap(one => next.get(one.id) ?? []))]));
    }
    return ways;
  }

  /** What one record at the end of a grouping is called there. */
  private keysOf(grouping: Grouping, last: Full | undefined): Key[] {
    if (grouping.by === "value" && !this.attributes.has(grouping.predicate) && !this.links.has(grouping.predicate)) throw new Stopped("not-found");
    if (!last) return [];
    if (grouping.by === "class") return [{ id: last.type.id, order: sortKey(last.type.label) }];
    if (grouping.by === "record") return [{ id: last.id, ref: { root: last.family.root, key: last.key }, order: sortKey(last.label) }];
    const { per } = grouping;
    return this.valuesOf(last, grouping.predicate).map((text): Key => {
      if (per && !read(text, "dates")) return { none: "unreadable" };
      const value = per ? text.slice(0, LENGTHS[per]) : text;
      return { value, size: sized(value) };
    });
  }

  /** What a record states for an attribute, which can be of another class. */
  valuesOf(record: Full | undefined, id: string): string[] {
    const found = this.attributes.get(id), text = found && record?.family.root === found.one.root ? record.texts.get(found.attribute.column) : undefined;
    const value = this.guard.visible(text) === undefined ? undefined : literal(text, found!.attribute.type)?.value;
    return value === undefined ? [] : [value];
  }

  /** Whether a record belongs to a group that someone names. */
  async isIn(conditions: Conditions, near: Family, { by, key }: Pick<Within, "by" | "key">, isRecord: (id: string) => Promise<boolean>): Promise<Sql> {
    if (!by.length) return sql`1 = 1`;
    const shared = sharedHops(by), rest = by.map(({ along = [] }) => along.slice(shared));
    const tests = await Promise.all(by.map((one, i) => this.testOf(one, key[i], isRecord)));
    const something = (from: Family) => Promise.all(by.map((one, i) => conditions.reach(from, rest[i], last => this.keyOf(one, last).isThere)));
    // Nothing recorded is a group only for a record that has no other.
    if (key.every(one => "none" in one && one.none === "missing")) return not(await conditions.reach(near, by[0].along?.slice(0, shared) ?? [], async from => any(await something(from))));
    return conditions.reach(near, by[0].along?.slice(0, shared) ?? [], async from => {
      const found = await something(from);
      return all(await Promise.all(tests.map((test, i) => test ? conditions.reach(from, rest[i], test) : not(found[i]))));
    });
  }

  /** What the last record has to be like for one key. Undefined for "nothing recorded", which is the lack of any. */
  private async testOf(grouping: Grouping, key: Within["key"][number], isRecord: (id: string) => Promise<boolean>): Promise<((last: Family) => Sql) | undefined> {
    if ("none" in key) return key.none === "missing" ? undefined : last => this.keyOf(grouping, last).is(UNREADABLE);
    if (grouping.by === "value" ? !("value" in key) : !("item" in key)) throw new Stopped("invalid");
    if ("value" in key) return last => key.value === UNREADABLE ? NOTHING : this.keyOf(grouping, last).is(key.value);
    const one = this.records.classes.get(key.item), ref = this.records.parse(key.item);
    if (!one && !this.links.has(key.item) && !this.attributes.has(key.item) && !(ref && await isRecord(key.item))) throw new Stopped("not-found");
    if (grouping.by === "class") return last => one?.root === last.root ? sql`${last.type} = ${number(last.members.indexOf(one))}` : NOTHING;
    return last => ref?.root === last.root ? last.has(ref) : NOTHING;
  }

  /** Follows links with joins. */
  private follow(near: Family, hops: readonly Hop[]): Way {
    const steps: Step[] = [];
    let last: Family | undefined = near;
    for (const { predicate, direction } of hops) {
      const link = this.links.get(predicate);
      if (!link && !this.attributes.has(predicate)) throw new Stopped("not-found");
      const side = link && ends(link, direction);
      if (!last || side?.near.root !== last.root) { last = undefined; continue; }
      const next = step(this.records, link!, direction, last, ++this.joined);
      steps.push(next);
      last = next.far;
    }
    return last ? { steps, last } : { steps: [] };
  }

  /** What a group is called: the columns that say it, a title beside them, how to read them, and conditions about the last record. */
  private keyOf(grouping: Grouping, last: Family | undefined): { columns: Sql[]; title?: Sql; read: (cells: (string | null)[], title: unknown) => Key; isThere: Sql; is: (value: string) => Sql } {
    const missing: Key = { none: "missing" }, nowhere = { columns: [NO_TEXT(last?.kind ?? "sqlite")], read: () => missing, isThere: NOTHING, is: () => NOTHING };
    if (grouping.by === "value" && !this.attributes.has(grouping.predicate) && !this.links.has(grouping.predicate)) throw new Stopped("not-found");
    if (!last) return nowhere;
    const { root, kind, members } = last, isThere = sql`${at(last.place(root), root.key[0])} IS NOT NULL`;
    if (grouping.by === "class") {
      return { ...nowhere, isThere, columns: [sql`CASE WHEN ${isThere} THEN ${last.type} END`], read: ([place]) => {
        if (place === null) return missing;
        const { id, label } = members[Number(place)];
        return { id, order: sortKey(label) };
      } };
    }
    if (grouping.by === "record") {
      return { ...nowhere, isThere, columns: last.keys(), title: root.name && last.text(root, root.name), read: (cells, title) => {
        if (cells[0] === null) return missing;
        const key = cells as string[];
        return { id: identify(root, key), ref: { root, key }, order: sortKey(this.guard.visible(title) ?? nameless(root, key)) };
      } };
    }
    const found = this.attributes.get(grouping.predicate);
    if (found?.one.root !== root) return nowhere;
    const { one, attribute: { column, type } } = found, { per } = grouping, text = last.text(one, column), shown = this.guard.shown(text, kind, column.type), whole = stated(text, type, kind);
    const said = per ? sql`CASE WHEN ${isDated(whole, kind)} THEN substr(${whole}, 1, ${number(LENGTHS[per])}) ELSE ${UNREADABLE} END` : whole;
    return { columns: [inOrder(sql`CASE WHEN ${shown} THEN ${said} END`, kind)], isThere: shown, is: value => all([shown, sql`${inOrder(said, kind)} = ${value}`]), read: ([cell]) => {
      if (cell === null) return missing;
      if (cell === UNREADABLE) return { none: "unreadable" };
      const value = per ? cell : literal(cell, type)?.value ?? cell;
      return { value, size: sized(value) };
    } };
  }

  /** What each record states for an attribute, ready to be added up. */
  private measure(family: Family, of: string, holds: Holds): { said: Sql; reading: Sql; total: Sql } | undefined {
    const { kind } = family, found = this.attributes.get(of), total = numbers(sql`reading`, sql`said`, holds, kind);
    if (found?.one.root !== family.root) return { said: number(0), reading: NO_TEXT(kind), total: sql`NULL` };
    const { one, attribute: { column, type } } = found, text = family.text(one, column), shown = this.guard.shown(text, kind, column.type);
    // SQLite's function sees by itself where there is nothing to read.
    return { said: kind === "sqlite" ? number(0) : sql`CASE WHEN ${shown} THEN 1 ELSE 0 END`, reading: sql`CASE WHEN ${shown} THEN ${reading(at(family.place(one), column), column, stated(text, type, kind), holds, kind)} END`, total };
  }
}

const distinct = (found: readonly Keyed[]) => [...new Map(found.map(one => [one.id, one])).values()];
/** One text for the name of a group, which no other group has. */
export const nameOf = (key: readonly Key[]) => JSON.stringify(key.map(one => "none" in one ? { none: one.none } : "value" in one ? { value: one.value } : one.id));

/** Links that two groupings start with. They are followed together, so that a site is only paired with its own country. */
function sharedHops([one, other]: readonly Grouping[]): number {
  if (!other) return 0;
  const [first, second] = [one.along ?? [], other.along ?? []];
  const apart = first.findIndex(({ predicate, direction }, i) => second[i]?.predicate !== predicate || second[i].direction !== direction);
  return apart < 0 ? first.length : apart;
}

const chained = ([first, ...rest]: readonly Step[]) => join([first.tables, ...rest.map(({ tables, on }) => sql` JOIN ${tables} ON ${on}`)], "");

/** From how many records there are, and a list of what their values add up to. */
function totalsOf([count, list]: Row, holds: Holds | undefined): Totals {
  const records = Number(count);
  if (!holds) return { records };
  const [found, unread, sum, smallest, largest] = JSON.parse(String(list ?? "[0,0]")) as (string | number | null)[];
  const values = Number(found ?? 0), unreadable = Number(unread ?? 0), counts = { records, values, missing: records - values - unreadable, unreadable };
  if (!values) return counts;
  const exact = (text: unknown) => plain(read(String(text), holds)!);
  return { ...counts, ...(holds === "dates" ? {} : withAverage(exact(sum), values)), smallest: exact(smallest), largest: exact(largest) };
}

/** Numbers by size and names in the order of names, with what has no key at the end. */
export function byKeys(a: Group, b: Group, down: boolean): number {
  return a.key.reduce((order, x, i) => order || compareKeys(x, b.key[i], down), 0);
}
function compareKeys(a: Key, b: Key, down: boolean): number {
  if ("none" in a || "none" in b) return Number("none" in a) - Number("none" in b) || ("none" in a && "none" in b && a.none !== b.none ? a.none === "missing" ? -1 : 1 : 0);
  const order = "value" in a && "value" in b ? bySize(a.size, b.size) : "id" in a && "id" in b ? a.order < b.order ? -1 : a.order > b.order ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0 : 0;
  return down ? -order : order;
}
