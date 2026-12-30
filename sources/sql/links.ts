/** Follows links, from one record at a time or inside a condition. */
import type { Condition, Direction, LinkCondition, ValueCondition } from "../../contract/explorer.ts";
import { Stopped } from "../../engine/run.ts";
import { fold } from "../../engine/text.ts";
import type { Rows } from "./connect.ts";
import { concat, containing, inOrder, like, whole } from "./dialect.ts";
import { not, number, type Family, type Guard } from "./family.ts";
import type { Attribute, Class, Link } from "./mapping.ts";
import { at, filled, holds, isRecord, match, select, sides, texts } from "./query.ts";
import { all, any, name, NOTHING, Sql, sql, type Kind } from "./statement.ts";
import type { Column } from "./structure.ts";
import type { Asking, Full, Records } from "./records.ts";
import { SEPARATOR } from "./values.ts";

/** Values that one side of a link may have for the other to be found by them, when a statement can't join the two. */
export const MOST_VALUES = 10_000;

/** Both ends of a link seen from one of them. The joining table, if there is one, is in the database where the link starts. */
export function ends({ from, to, columns, toColumns, through }: Link, direction: Direction) {
  const isOut = direction === "out";
  return {
    near: isOut ? from : to, far: isOut ? to : from,
    /** Columns of the near side, of the joining table for both sides, and of the far side. What is next to each other is equal. */
    own: isOut ? through ? from.key : columns : toColumns, other: isOut ? toColumns : through ? from.key : columns,
    through: through && { table: through.table, source: from.source, near: isOut ? through.from : through.to, far: isOut ? through.to : through.from },
  };
}

/** Which records of the far family a link leads to from one record. Undefined when it leads nowhere. */
export async function leadsTo(ask: Asking, records: Records, link: Link, direction: Direction, near: Full): Promise<Sql | undefined> {
  const { own, other, far, through } = ends(link, direction);
  const values = own.map(column => near.texts.get(column) ?? null);
  if (!values.every(value => value !== null)) return undefined;
  const family = records.of(far), place = family.place(far);
  if (!through) return all([family.is(far), holds(place, other, [values], family.kind)]);
  const joins = sql`FROM ${through.table} AS t WHERE ${all([holds("t", through.near, [values], records.kindOf(through.source)), filled("t", through.far)])}`;
  if (through.source === far.source) return all([family.is(far), other.length === 1 ? isAmong(place, other[0], through.far[0], joins, family.kind) : sql`EXISTS (SELECT 1 ${joins} AND ${match(place, other, "t", through.far, family.kind)})`]);
  // The far side is in another database, so its values have to travel.
  const found = await ask.rows(through.source, sql`SELECT DISTINCT ${select(texts("t", through.far, records.kindOf(through.source)))} ${joins} LIMIT ${MOST_VALUES + 1}`);
  if (found.length > MOST_VALUES) throw new Stopped("budget");
  return all([family.is(far), holds(place, other, found as string[][], family.kind)]);
}

/** Every database is quick with this form, while some look at every row for the same thing with EXISTS. */
function isAmong(place: string, column: Column, value: Column, joins: Sql, kind: Kind): Sql {
  const [left, right] = sides(place, column, "t", value, kind);
  return sql`${left} IN (SELECT ${right} ${joins})`;
}

/** The tables of a link: `a` is where it starts, and `t` joins two keys if need be. With `far`, `b` is where it leads, in the same database. */
export function tablesOf({ from, to, columns, toColumns, through }: Link, kind: Kind, far?: "JOIN" | "LEFT JOIN"): { tables: Sql; where: Sql } {
  const start = through ? sql`${through.table} AS t JOIN ${from.table} AS a ON ${match("a", from.key, "t", through.from, kind)}` : sql`${from.table} AS a`;
  const [side, values] = through ? ["t", through.to] : ["a", columns];
  const end = far ? sql` ${new Sql([far])} ${to.table} AS b ON ${all([match("b", toColumns, side, values, kind), isRecord(to, "b", kind)])}` : sql``;
  return { tables: sql`${start}${end}`, where: all([isRecord(from, "a", kind), filled(side, values)]) };
}

/** From values of some columns to what the same rows have in others. Two databases can only be compared like this, letter for letter. */
export async function lookup(rows: Rows, table: Sql, where: Sql, by: readonly Column[], values: readonly string[][], wanted: readonly Column[], kind: Kind, limit?: number) {
  const distinct = [...new Map(values.map(value => [JSON.stringify(value), value])).values()];
  const found = new Map<string, string[][]>();
  if (!distinct.length) return found;
  const read = await rows(sql`SELECT ${select([...texts("t", by, kind), ...texts("t", wanted, kind)])} FROM ${table} AS t WHERE ${all([where, holds("t", by, distinct, kind)])}${limit === undefined ? sql`` : sql` LIMIT ${limit + 1}`}`);
  if (limit !== undefined && read.length > limit) throw new Stopped("budget");
  for (const row of read) {
    const value = JSON.stringify(row.slice(0, by.length));
    found.set(value, [...found.get(value) ?? [], row.slice(by.length) as string[]]);
  }
  return found;
}

/** Turns the conditions of a question into one for a statement. */
export class Conditions {
  private count = 0;

  constructor(private readonly ask: Asking, private readonly records: Records, private readonly guard: Guard, private readonly links: ReadonlyMap<string, Link>,
              private readonly attributes: ReadonlyMap<string, { one: Class; attribute: Attribute }>) {}

  async all(near: Family, conditions: readonly Condition[]): Promise<Sql> {
    return all(await Promise.all(conditions.map(one => "direction" in one ? this.link(near, one) : this.value(near, one))));
  }

  /** How many neighbours a link condition finds for each record, as an expression. */
  async neighbours(near: Family, condition: LinkCondition): Promise<Sql> {
    const found = await this.beyond(near, condition);
    return found ? sql`(SELECT count(DISTINCT ${identity(found.far)}) ${found.rows})` : number(0);
  }

  private async link(near: Family, condition: LinkCondition): Promise<Sql> {
    const { count = 1 } = condition;
    if (typeof count === "number" && count > 1) return sql`${await this.neighbours(near, condition)} >= ${number(count)}`;
    const found = await this.beyond(near, condition);
    const exists = found ? sql`EXISTS (SELECT 1 ${found.rows})` : NOTHING;
    return count === "none" ? sql`NOT (${exists})` : exists;
  }

  /** The neighbours that count, as the end of a statement. Undefined if this link never starts from such a record. */
  private async beyond(near: Family, { predicate, direction, type, item, where = [] }: LinkCondition): Promise<{ far: Family; rows: Sql } | undefined> {
    const link = this.links.get(predicate);
    if (!link && !this.attributes.has(predicate)) throw new Stopped("not-found");
    const kind = type === undefined ? undefined : this.records.classes.get(type);
    if (type !== undefined && !kind) throw new Stopped("not-found");
    const ref = item === undefined ? undefined : this.records.parse(item);
    if (item !== undefined && !(ref && (await this.records.read(this.ask, [ref])).size)) throw new Stopped("not-found");
    if (!link) return undefined;
    const side = ends(link, direction);
    if (side.near.root !== near.root) return undefined;
    if (side.near.source !== side.far.source) throw new Stopped("unsupported");
    const far = this.records.of(side.far).as(`f${++this.count}`), through = `t${this.count}`;
    const [place, start] = [far.place(side.far), near.place(side.near)];
    const conditions = [far.is(side.far), ...kind ? [far.is(kind)] : [], ...ref ? [ref.root === far.root ? far.has(ref) : NOTHING] : []];
    const nested = await this.all(far, where);
    if (!side.through) return { far, rows: sql`FROM ${far.from} WHERE ${all([match(place, side.other, start, side.own, far.kind), ...conditions, nested])}` };
    const joining = sql`JOIN ${side.through.table} AS ${name(through)} ON ${match(place, side.other, through, side.through.far, far.kind)}`;
    return { far, rows: sql`FROM ${far.from} ${joining} WHERE ${all([match(through, side.through.near, start, side.own, far.kind), ...conditions, nested])}` };
  }

  private value(near: Family, { predicate, test, value = "" }: ValueCondition): Sql {
    const found = this.attributes.get(predicate);
    if (!found && !this.links.has(predicate)) throw new Stopped("not-found");
    if (!found || found.one.root !== near.root) return test === "absent" ? sql`1 = 1` : NOTHING;
    const { one, attribute: { column } } = found;
    const text = near.text(one, column);
    const shown = this.guard.shown(text, near.kind);
    if (test === "present") return shown;
    if (test === "absent") return not(shown);
    return all([compare(at(near.place(one), column), text, column, test, value.trim(), near), shown]);
  }
}

/** One text for the key of a record, so that it can be counted once. */
const identity = (family: Family): Sql => concat(family.keys().flatMap((part, i) => i ? [sql`${SEPARATOR}`, part] : [part]), family.kind);

const NUMBER = /^-?\d{1,30}(\.\d{1,30})?$/;

/** Numbers by size and dates by time, to the precision asked for, so that "to 2026-12-30" includes that whole day. */
function compare(column: Sql, text: Sql, { type }: Column, test: "is" | "contains" | "from" | "to", asked: string, { kind, unicode }: Family): Sql {
  const isNumber = ["small", "integer", "big", "decimal", "double"].includes(type), isTime = ["date", "dateTime", "instant"].includes(type);
  const size = sql`CAST(${asked} AS ${kind === "mysql" ? sql`DECIMAL(65, 30)` : sql`numeric`})`;
  // Databases write 2026-12-30 09:15:00+00 for what Explorer shows as 2026-12-30T09:15:00Z.
  const moment = asked.replace(/T(?=\d)/i, " ").replace(/Z$/i, "");
  if (type === "boolean" && (test === "is" || test === "contains")) {
    const fits = ["false", "true"].filter(word => test === "is" ? word === fold(asked) : word.includes(fold(asked)));
    return any(fits.map(word => sql`${column} = ${kind === "postgres" ? word : word === "true" ? 1 : 0}`));
  }
  if (test === "contains") return like(text, containing(fold(isTime ? moment : asked)), kind, unicode);
  if (isTime) {
    const start = inOrder(sql`substr(${kind === "sqlite" ? sql`replace(${text}, 'T', ' ')` : text}, 1, ${number(moment.length)})`, kind);
    if (!/^\d{4}-\d\d-\d\d/.test(moment) || test === "is" && type !== "date" && moment.length < 19) return NOTHING;
    return test === "is" ? sql`${start} = ${moment}` : test === "from" ? sql`${start} >= ${moment}` : sql`${start} <= ${moment}`;
  }
  if (isNumber) return !NUMBER.test(asked) ? NOTHING : test === "is" ? sql`${column} = ${size}` : test === "from" ? sql`${column} >= ${size}` : sql`${column} <= ${size}`;
  // Text has no size. Released data compares the numbers in it, which a database would have to guess at.
  if (test !== "is") throw new Stopped("unsupported");
  return like(text, whole(fold(asked)), kind, unicode);
}
