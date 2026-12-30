/** Follows links, from one record at a time or inside a condition. */
import type { Condition, Direction, Hop, LinkCondition, ValueCondition } from "../../contract/explorer.ts";
import { Stopped } from "../../engine/run.ts";
import { fold } from "../../engine/text.ts";
import type { Rows } from "./connect.ts";
import { containing, inOrder, isDated, like, numberIn, stated, whole } from "./dialect.ts";
import { not, number, oneText, type Family, type Guard } from "./family.ts";
import type { Attribute, Class, Link } from "./mapping.ts";
import { at, filled, holds, isRecord, match, select, sides, texts } from "./query.ts";
import { all, any, join, name, NOTHING, Sql, sql, type Kind } from "./statement.ts";
import type { Column } from "./structure.ts";
import type { Asking, Full, Records } from "./records.ts";

/** Values that may travel from one database to another for one link, and for all conditions of a question together. */
const MOST_VALUES = 10_000, MOST_TOGETHER = 30_000;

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
  if (through.source === far.source) return all([family.is(far), other.length === 1 ? isJoined(place, other[0], through.far[0], joins, family.kind) : sql`EXISTS (SELECT 1 ${joins} AND ${match(place, other, "t", through.far, family.kind)})`]);
  // The far side is in another database, so its values have to travel.
  const found = await ask.rows(through.source, sql`SELECT DISTINCT ${select(texts("t", through.far, records.kindOf(through.source)))} ${joins} LIMIT ${MOST_VALUES + 1}`);
  if (found.length > MOST_VALUES) throw new Stopped("budget");
  return all([family.is(far), holds(place, other, found as string[][], family.kind)]);
}

/** Every database is quick with this form, while some look at every row for the same thing with EXISTS. */
function isJoined(place: string, column: Column, value: Column, joins: Sql, kind: Kind): Sql {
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

/** Joins within a join. A table alone would lose its short name in brackets. */
export const bracketed = (tables: Sql, areJoined: boolean) => areJoined ? sql`(${tables})` : tables;

/** One link as a join. With `isSingle` tables there is one row for each record at most. */
export interface Step { tables: Sql; on: Sql; far: Family; isSingle: boolean }

/** Follows a link from records that a statement has already. `turn` gives the tables names of their own. */
export function step(records: Records, link: Link, direction: Direction, near: Family, turn: number): Step {
  const { near: start, far: end, own, other, through } = ends(link, direction);
  const far = records.of(end).as(`g${turn}`), joining = `j${turn}`, place = far.place(end), from = near.place(start);
  return {
    far, tables: through ? sql`(${far.from} JOIN ${through.table} AS ${name(joining)} ON ${match(place, other, joining, through.far, far.kind)})` : bracketed(far.from, far.members.length > 1),
    on: all([through ? match(joining, through.near, from, own, far.kind) : match(place, other, from, own, far.kind), far.is(end)]),
    isSingle: direction === "out" && !through && other === end.key,
  };
}

/** From values of some columns to what the same rows have in others. Two databases can only be compared like this, letter for letter. */
export async function lookup(rows: Rows, table: Sql, where: Sql, by: readonly Column[], values: readonly string[][], wanted: readonly Column[], kind: Kind, limit?: number) {
  const distinct = [...new Map(values.map(value => [JSON.stringify(value), value])).values()];
  const found = new Map<string, string[][]>();
  if (!distinct.length) return found;
  const read = await rows(sql`SELECT ${select([...texts("t", by, kind), ...texts("t", wanted, kind)])} FROM ${table} AS t WHERE ${all([where, holds("t", by, distinct, kind)])}${limit === undefined ? sql`` : sql` LIMIT ${limit + 1}`}`);
  if (limit !== undefined && read.length > limit) throw new Stopped("budget");
  for (const row of read) {
    // An empty column leads nowhere.
    if (row.includes(null)) continue;
    const value = JSON.stringify(row.slice(0, by.length));
    found.set(value, [...found.get(value) ?? [], row.slice(by.length) as string[]]);
  }
  return found;
}

/** What can be said about the neighbours that a link condition finds for a record. */
interface Neighbours {
  some: Sql;
  none: Sql;
  atLeast(count: number): Sql;
  /** A statement with the key of a record and the number of its neighbours in each row. Records without any may be missing. */
  numbers(records?: readonly Full[]): Sql;
}
/** Columns of a table in a statement of its own database. */
interface Holding { source: string; kind: Kind; from: Sql; place: string; columns: readonly Column[] }
/** Rows beside a record: their columns hold the same as some of the record's, and `number` counts what is in a group of them. */
interface Beside extends Holding { where: Sql; number: Sql }

/** Turns the conditions of a question into one for a statement. */
export class Conditions {
  private count = 0;
  private room = MOST_TOGETHER;
  private readonly known = new Map<LinkCondition, Promise<Neighbours>>();

  constructor(private readonly ask: Asking, private readonly records: Records, private readonly guard: Guard, private readonly links: ReadonlyMap<string, Link>,
              private readonly attributes: ReadonlyMap<string, { one: Class; attribute: Attribute }>) {}

  async all(near: Family, conditions: readonly Condition[]): Promise<Sql> {
    return all(await Promise.all(conditions.map(async one => {
      if (!("direction" in one)) return this.value(near, one);
      const { count = 1 } = one, found = await this.neighbours(near, one);
      return count === "none" ? found.none : count > 1 ? found.atLeast(count) : found.some;
    })));
  }

  /** The same condition is looked into once, for finding records and then for their numbers. */
  neighbours(near: Family, condition: LinkCondition): Promise<Neighbours> {
    const found = this.known.get(condition) ?? this.find(near, condition);
    this.known.set(condition, found);
    return found;
  }

  private async find(near: Family, { predicate, direction, type, item, where = [] }: LinkCondition): Promise<Neighbours> {
    this.relationship(predicate);
    const kind = type === undefined ? undefined : this.records.classes.get(type);
    if (type !== undefined && !kind) throw new Stopped("not-found");
    const ref = item === undefined ? undefined : this.records.parse(item);
    if (item !== undefined && !(ref && (await this.records.read(this.ask, [ref])).size)) throw new Stopped("not-found");
    return this.along(near, { predicate, direction }, async far => all([...kind ? [far.is(kind)] : [], ...ref ? [ref.root === far.root ? far.has(ref) : NOTHING] : [], await this.all(far, where)]));
  }

  /** The link of this name, or nothing for an attribute, which leads to no record. */
  private relationship(predicate: string): Link | undefined {
    const link = this.links.get(predicate);
    if (!link && !this.attributes.has(predicate)) throw new Stopped("not-found");
    return link;
  }

  /** Whether some links, one after another, lead to a record that meets a condition. Without any, it is about the record itself. */
  async reach(near: Family, [hop, ...rest]: readonly Hop[], condition: (last: Family) => Sql | Promise<Sql>): Promise<Sql> {
    return hop ? (await this.along(near, hop, far => this.reach(far, rest, condition))).some : condition(near);
  }

  /** Neighbours that meet a condition, which is put together once their table has a name in the statement. */
  async along(near: Family, { predicate, direction }: Hop, condition: (far: Family) => Promise<Sql>): Promise<Neighbours> {
    const link = this.relationship(predicate), side = link && ends(link, direction);
    // This link never starts from such a record.
    if (side?.near.root !== near.root) return isAmong(near, near.root, near.root.key, []);
    const { near: start, far: end, own, other, through } = side;
    const far = this.records.of(end).as(`f${++this.count}`), joining = `t${this.count}`;
    const wanted = all([far.is(end), await condition(far)]);
    // The far side, with the joining table if that is in the same database.
    const there = { source: end.source, kind: far.kind, where: wanted, number: sql`count(DISTINCT ${far.whole()})` };
    const beyond: Beside = through?.source === end.source
      ? { ...there, from: sql`${far.from} JOIN ${through.table} AS ${name(joining)} ON ${match(far.place(end), other, joining, through.far, far.kind)}`, place: joining, columns: through.near }
      : { ...there, from: far.from, place: far.place(end), columns: other };
    if (start.source === end.source) return isBeside(near, start, own, beyond);

    // No statement can look into two databases, so the values that join them travel.
    const here = { source: start.source, kind: near.kind };
    if (through?.source !== start.source) return isAmong(near, start, own, await this.travelling(beyond, { ...here, from: near.from, place: near.place(start), columns: own }));
    const table: Holding = { ...here, from: sql`${through.table} AS ${name(joining)}`, place: joining, columns: through.far };
    const values = await this.travelling(beyond, table);
    const isOneOf = (values: Counted[]) => holds(joining, through.far, values.map(({ value }) => value), near.kind);
    const value = oneText(texts(joining, through.far, near.kind), near.kind);
    const sums = [...byCount(values)].map(([count, values]) => sql`${number(count)} * count(DISTINCT CASE WHEN ${isOneOf(values)} THEN ${value} END)`);
    return isBeside(near, start, own, { ...table, where: isOneOf(values), columns: through.near, number: sums.length ? sql`(${join(sums, " + ")})` : number(0) });
  }

  /** What the far side holds in the columns that join it, with the number of records behind each. If that is too much, it is only asked for what the near side has. */
  private async travelling({ source, kind, from, where, place, columns, number: count }: Beside, near: Holding): Promise<Counted[]> {
    const exact = ({ place, columns, kind }: Pick<Holding, "place" | "columns" | "kind">) => texts(place, columns, kind).map(text => inOrder(text, kind));
    const read = (...more: Sql[]) => this.ask.rows(source, sql`SELECT ${select([...exact({ place, columns, kind }), count])} FROM ${from} WHERE ${all([where, filled(place, columns), ...more])} GROUP BY ${positions(columns)} LIMIT ${MOST_VALUES + 1}`);
    let found = await read();
    if (found.length > MOST_VALUES) {
      const known = await this.ask.rows(near.source, sql`SELECT DISTINCT ${select(exact(near))} FROM ${near.from} WHERE ${filled(near.place, near.columns)} LIMIT ${MOST_VALUES + 1}`);
      if (known.length <= MOST_VALUES) found = await read(holds(place, columns, known as string[][], kind));
    }
    this.room -= found.length * columns.length;
    if (found.length > MOST_VALUES || this.room < 0) throw new Stopped("budget");
    return found.map(row => ({ value: row.slice(0, -1) as string[], count: Number(row.at(-1)) }));
  }

  private value(near: Family, { predicate, test, value = "" }: ValueCondition): Sql {
    const found = this.attributes.get(predicate);
    if (!found && !this.links.has(predicate)) throw new Stopped("not-found");
    if (!found || found.one.root !== near.root) return test === "absent" ? sql`1 = 1` : NOTHING;
    const { one, attribute: { column } } = found;
    const text = near.text(one, column);
    const shown = this.guard.shown(text, near.kind, column.type);
    if (test === "present") return shown;
    if (test === "absent") return not(shown);
    return all([compare(at(near.place(one), column), text, column, test, value.trim(), near), shown]);
  }
}

/** The numbers of the first columns of a statement, to group by them. */
const positions = (columns: readonly unknown[]) => join(columns.map((_, i) => number(i + 1)), ", ");
const tuple = (parts: readonly Sql[]) => sql`(${join(parts, ", ")})`;

function isBeside(near: Family, start: Class, own: readonly Column[], { kind, from, where, place, columns, number: count }: Beside): Neighbours {
  const pairs = own.map((column, i) => sides(place, columns[i], near.place(start), column, kind));
  const [theirs, mine] = [pairs.map(([theirs]) => theirs), pairs.map(([, mine]) => mine)];
  const rows = (...more: Sql[]) => sql`FROM ${from} WHERE ${all([where, filled(place, columns), ...more])}`;
  // Without an index on these columns, SQLite would look through all rows for each record. This way it does so once.
  const some = kind === "sqlite" ? sql`${tuple(mine)} IN (SELECT ${join(theirs, ", ")} ${rows()})` : sql`EXISTS (SELECT 1 ${rows(...pairs.map(pair => join(pair, " = ")))})`;
  return {
    some, none: kind === "sqlite" ? not(some) : sql`NOT (${some})`,
    atLeast: least => sql`${tuple(mine)} IN (SELECT ${join(theirs, ", ")} ${rows()} GROUP BY ${positions(own)} HAVING ${count} >= ${number(least)})`,
    numbers: records => {
      const values = records && [holds(place, columns, records.map(({ texts }) => own.map(column => texts.get(column) ?? null)).filter((value): value is string[] => !value.includes(null)), kind)];
      const counted = sql`SELECT ${select([...theirs, count])} ${rows(...values ?? [])} GROUP BY ${positions(own)}`;
      return sql`SELECT ${select([...near.keys(), name("counted", "c" + own.length)])} FROM ${near.from} JOIN (${counted}) AS counted ON ${all(mine.map((one, i) => sql`${name("counted", "c" + i)} = ${one}`))} WHERE ${these(near, start, records)}`;
    },
  };
}

/** Values that came from another database, with the number of records behind each. */
interface Counted { value: string[]; count: number }
function byCount(values: readonly Counted[]): Map<number, Counted[]> {
  const groups = new Map<number, Counted[]>();
  for (const one of values) if (!groups.get(one.count)?.push(one)) groups.set(one.count, [one]);
  return groups;
}

function isAmong(near: Family, start: Class, own: readonly Column[], values: readonly Counted[]): Neighbours {
  const isOneOf = (values: readonly Counted[]) => holds(near.place(start), own, values.map(({ value }) => value), near.kind);
  const some = isOneOf(values);
  const count = values.length ? sql`CASE ${join([...byCount(values)].map(([count, values]) => sql`WHEN ${isOneOf(values)} THEN ${number(count)}`), " ")} ELSE 0 END` : number(0);
  return {
    some, none: not(some), atLeast: least => isOneOf(values.filter(({ count }) => count >= least)),
    numbers: records => sql`SELECT ${select([...near.keys(), count])} FROM ${near.from} WHERE ${these(near, start, records)}`,
  };
}

/** Some records, or all of a class. */
const these = (near: Family, start: Class, records?: readonly Full[]) =>
  records ? near.has(...records.map(({ key }) => ({ root: near.root, key }))) : all([near.is(near.root), near.is(start)]);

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
  if (test === "is") return like(text, whole(fold(asked)), kind, unicode);
  // Text can hold numbers or dates too, and is compared as what it is asked for.
  const said = stated(text, type, kind), beside = (one: Sql, value: Sql) => test === "from" ? sql`${one} >= ${value}` : sql`${one} <= ${value}`;
  if (NUMBER.test(asked)) return beside(numberIn(said, kind), size);
  return /^\d{4}-\d\d-\d\d/.test(asked) ? all([isDated(said, kind), beside(inOrder(sql`substr(${said}, 1, ${number(asked.length)})`, kind), sql`${asked}`)]) : NOTHING;
}
