/** Pieces of statements that the snapshot and the live view have in common. */
import type { Class } from "./mapping.ts";
import { all, any, join, list, name, NOTHING, sql, type Kind, type Sql, type Value } from "./statement.ts";
import type { Column } from "./structure.ts";
import { asText } from "./values.ts";

/** A column of the table that goes by this short name in the statement. */
export const at = (alias: string, column: Column) => name(alias, column.name);
export const texts = (alias: string, columns: readonly Column[], kind: Kind) => columns.map(column => asText(at(alias, column), column, kind));

/** Each expression under a name of its own: c0, c1 and so on. */
export const select = (expressions: readonly Sql[]) => join(expressions.map((one, i) => sql`${one} AS ${name("c" + i)}`), ", ");

/** Two columns, ready to be compared. What looks the same is the same, also when one is a number and the other text. */
export function sides(alias: string, column: Column, other: string, second: Column, kind: Kind): [Sql, Sql] {
  const sort = ({ type }: Column) => ["small", "integer", "big"].includes(type) ? "integer" : type;
  if (sort(column) === sort(second)) return [at(alias, column), at(other, second)];
  return [asText(at(alias, column), column, kind), asText(at(other, second), second, kind)];
}

/** Whether columns of one table hold the same as columns of another. */
export const match = (alias: string, columns: readonly Column[], other: string, others: readonly Column[], kind: Kind) =>
  all(columns.map((column, i) => join(sides(alias, column, other, others[i], kind), " = ")));

export const filled = (alias: string, columns: readonly Column[]) => all(columns.filter(({ nullable }) => nullable).map(column => sql`${at(alias, column)} IS NOT NULL`));

/** A row of a narrower class only is a record if the broadest class has one too, which has its name. */
export const isRecord = (one: Class, alias: string, kind: Kind) => one.root === one ? filled(alias, one.key)
  : sql`EXISTS (SELECT 1 FROM ${one.root.table} AS root WHERE ${match("root", one.root.key, alias, one.key, kind)})`;

const RANGES: Partial<Record<Column["type"], bigint>> = { small: 2n ** 15n, integer: 2n ** 31n, big: 2n ** 63n };
const FORMS: Partial<Record<Column["type"], RegExp>> = {
  decimal: /^-?\d{1,60}(\.\d{1,60})?$/, double: /^-?\d{1,20}(\.\d{1,20})?([eE][+-]?\d{1,2})?$/, date: /^\d{4}-\d\d-\d\d$/, time: /^\d\d:\d\d(:\d\d(\.\d{1,6})?)?$/,
  dateTime: /^\d{4}-\d\d-\d\d \d\d:\d\d(:\d\d(\.\d{1,6})?)?$/, instant: /^\d{4}-\d\d-\d\d \d\d:\d\d(:\d\d(\.\d{1,6})?)?(\+00(:00)?)?$/, uuid: /^[0-9a-f]{8}(-?[0-9a-f]{4}){3}-?[0-9a-f]{12}$/i,
};

/** A value for a column to be compared with, or undefined for a text that no such column can hold. PostgreSQL would stop at it. */
export function valueFor({ type }: Column, text: string, kind: Kind): Value | undefined {
  const range = RANGES[type];
  if (range !== undefined) {
    if (!/^-?\d{1,19}$/.test(text)) return undefined;
    const number = BigInt(text);
    return number < -range || number >= range ? undefined : kind === "postgres" ? text : number;
  }
  if (type === "boolean") return !/^(true|false|0|1)$/.test(text) ? undefined : kind === "postgres" ? text : text === "true" || text === "1" ? 1 : 0;
  const isDay = !["date", "dateTime", "instant"].includes(type) || new Date(text.slice(0, 10)).toJSON()?.startsWith(text.slice(0, 10));
  return !text.includes("\0") && isDay && (FORMS[type]?.test(text) ?? true) ? text : undefined;
}

/** Whether these columns hold one of the values, each of which has one text for every column. */
export function holds(alias: string, columns: readonly Column[], values: readonly (readonly string[])[], kind: Kind): Sql {
  const rows = values.map(texts => texts.map((text, i) => valueFor(columns[i], text, kind))).filter(row => row.every(value => value !== undefined));
  // A type without a form of its own is compared by what it looks like.
  const side = (column: Column) => column.type === "other" || column.type === "list" ? asText(at(alias, column), column, kind) : at(alias, column);
  if (!rows.length) return NOTHING;
  if (columns.length === 1) return rows.length === 1 ? sql`${side(columns[0])} = ${rows[0][0]!}` : sql`${side(columns[0])} IN (${list(rows.map(([value]) => value!))})`;
  // SQLite can't read an expression that is nested as deeply as a long row of ORs.
  if (kind === "sqlite") return sql`(${join(columns.map(side), ", ")}) IN (VALUES ${join(rows.map(row => sql`(${list(row.map(value => value!))})`), ", ")})`;
  return any(rows.map(row => all(row.map((value, i) => sql`${side(columns[i])} = ${value!}`))));
}
