/** Reads which tables a database has, what their columns hold, and how they refer to each other. */
import type { Datatype } from "../export.ts";
import type { Database, Row } from "./connect.ts";
import { sql, type Sql } from "./statement.ts";

/** `instant` is a time with a time zone, `list` an array, `other` anything that has a text form. What is `binary` can't be shown. */
export type Type = "small" | "integer" | "big" | "decimal" | "double" | "boolean" | "date" | "dateTime" | "instant" | "time" | "uuid" | "string" | "list" | "other" | "binary";
export const datatypeOf = (type: Type): Datatype => ({
  small: "integer", integer: "integer", big: "integer", decimal: "decimal", double: "double", boolean: "boolean", date: "date",
  dateTime: "dateTime", instant: "dateTime", time: "time", uuid: "string", string: "string", list: "string", other: "string", binary: "string",
} as const)[type];

export interface Column {
  name: string;
  type: Type;
  nullable: boolean;
  comment?: string;
  /** Everything it may hold, if the database has a list of that. */
  values?: string[];
}
export interface ForeignKey { columns: string[]; schema?: string; table: string; to: string[] }
export interface Table {
  /** Missing for the schema that a connection starts in. */
  schema?: string;
  name: string;
  view: boolean;
  comment?: string;
  columns: Column[];
  /** The primary key. Without one, columns that are always filled and never the same twice. */
  key: string[];
  unique: string[][];
  links: ForeignKey[];
}
export interface Structure {
  tables: Table[];
  /** Names of Django apps, which its tables start with. */
  apps: string[];
  /** Whether text is kept in a form that accents can be taken off. */
  unicode: boolean;
}

export async function readStructure(database: Database, signal?: AbortSignal): Promise<Structure> {
  const read = { postgres: fromPostgres, mysql: fromMysql, sqlite: fromSqlite }[database.kind];
  const found = await read(statement => database.rows(statement, signal));
  for (const table of found.tables) {
    const filled = (columns: string[]) => columns.every(name => table.columns.some(column => column.name === name && !column.nullable));
    if (!table.key.length) table.key = table.unique.find(filled) ?? [];
  }
  const hasApps = found.tables.some(({ schema, name }) => !schema && name === "django_content_type");
  const apps = hasApps ? await database.rows(sql`SELECT DISTINCT app_label FROM django_content_type ORDER BY 1`, signal) : [];
  return { ...found, apps: apps.map(([app]) => String(app)) };
}

type Read = (statement: Sql) => Promise<Row[]>;
type Found = Omit<Structure, "apps">;

/** Collects what several queries say about each table, which every query names in its first column. */
class Tables {
  private readonly known = new Map<string, Table>();

  add(key: unknown, about: Pick<Table, "name" | "view"> & { schema?: unknown; comment?: unknown }) {
    const { schema, comment, name, view } = about;
    this.known.set(String(key), { ...(schema ? { schema: String(schema) } : {}), name, view, ...(comment ? { comment: String(comment) } : {}), columns: [], key: [], unique: [], links: [] });
  }

  find = (key: unknown) => this.known.get(String(key));

  all() {
    return [...this.known.values()].filter(table => table.columns.length);
  }
}

/** Turns one row per column into one list of columns per constraint, in order. */
function grouped(rows: Row[], keys: number): Map<string, Row[]> {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const key = JSON.stringify(row.slice(0, keys).map(String));
    groups.set(key, [...groups.get(key) ?? [], row]);
  }
  return groups;
}
const texts = (list: unknown) => JSON.parse(String(list)) as string[];

const POSTGRES: Record<string, Type> = {
  int2: "small", int4: "integer", int8: "big", numeric: "decimal", float4: "double", float8: "double", bool: "boolean", date: "date",
  timestamp: "dateTime", timestamptz: "instant", time: "time", timetz: "time", uuid: "uuid",
  text: "string", varchar: "string", bpchar: "string", citext: "string", name: "string", bytea: "binary", tsvector: "binary", tsquery: "binary",
};

/** Views of the SQL standard hide keys from someone who may only read, so this asks the catalog itself. */
async function fromPostgres(read: Read): Promise<Found> {
  const own = sql`n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'`;
  const [[encoding]] = await read(sql`SELECT current_setting('server_encoding')`);
  const tables = new Tables();
  // Leaves out partitions, whose rows their table shows too, and what an extension brought along.
  for (const [id, schema, name, view, comment] of await read(sql`
    SELECT c.oid, CASE WHEN n.nspname = current_schema() THEN NULL ELSE n.nspname END, c.relname, c.relkind IN ('v', 'm'), obj_description(c.oid, 'pg_class')
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f') AND ${own} AND has_schema_privilege(n.oid, 'USAGE')
      AND NOT EXISTS (SELECT 1 FROM pg_inherits i WHERE i.inhrelid = c.oid)
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')
    ORDER BY 2 NULLS FIRST, 3`)) tables.add(id, { schema, name: String(name), view: !!view, comment });
  for (const [id, name, required, comment, type, kind, category, builtIn, values] of await read(sql`
    SELECT a.attrelid, a.attname, a.attnotnull, col_description(a.attrelid, a.attnum), b.typname, b.typtype, b.typcategory, s.nspname = 'pg_catalog',
      CASE WHEN b.typtype = 'e' THEN (SELECT CAST(json_agg(e.enumlabel ORDER BY e.enumsortorder) AS text) FROM pg_enum e WHERE e.enumtypid = b.oid) END
    FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_type t ON t.oid = a.atttypid JOIN pg_type b ON b.oid = CASE WHEN t.typtype = 'd' THEN t.typbasetype ELSE t.oid END JOIN pg_namespace s ON s.oid = b.typnamespace
    WHERE ${own} AND a.attnum > 0 AND NOT a.attisdropped AND has_column_privilege(a.attrelid, a.attnum, 'SELECT') ORDER BY a.attrelid, a.attnum`)) {
    tables.find(id)?.columns.push({
      name: String(name), nullable: !required, ...(comment ? { comment: String(comment) } : {}), ...(values ? { values: texts(values) } : {}),
      type: category === "A" ? "list" : POSTGRES[String(type)] ?? (builtIn || kind === "e" ? "other" : "binary"),
    });
  }
  for (const [id, primary, columns] of await read(sql`
    SELECT i.indrelid, i.indisprimary, CAST(json_agg(a.attname ORDER BY k.place) AS text)
    FROM pg_index i CROSS JOIN LATERAL unnest(CAST(i.indkey AS smallint[])) WITH ORDINALITY k(number, place) JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.number
    WHERE i.indisunique AND i.indisvalid AND i.indpred IS NULL AND i.indexprs IS NULL AND k.place <= i.indnkeyatts
    GROUP BY i.indexrelid, i.indrelid, i.indisprimary ORDER BY i.indexrelid`)) {
    const table = tables.find(id);
    if (primary && table) table.key = texts(columns);
    else table?.unique.push(texts(columns));
  }
  const columns = (table: Sql, numbers: Sql) => sql`(
    SELECT CAST(json_agg(a.attname ORDER BY k.place) AS text) FROM unnest(${numbers}) WITH ORDINALITY k(number, place) JOIN pg_attribute a ON a.attrelid = ${table} AND a.attnum = k.number)`;
  for (const [id, other, from, to] of await read(sql`
    SELECT r.conrelid, r.confrelid, ${columns(sql`r.conrelid`, sql`r.conkey`)}, ${columns(sql`r.confrelid`, sql`r.confkey`)}
    FROM pg_constraint r WHERE r.contype = 'f' AND r.conparentid = 0 ORDER BY r.oid`)) {
    const target = tables.find(other);
    if (target) tables.find(id)?.links.push({ columns: texts(from), ...(target.schema ? { schema: target.schema } : {}), table: target.name, to: texts(to) });
  }
  return { tables: tables.all(), unicode: encoding === "UTF8" };
}

const MYSQL: Record<string, Type> = {
  tinyint: "big", smallint: "big", mediumint: "big", int: "big", bigint: "big", year: "big", decimal: "decimal", float: "double", double: "double", date: "date",
  datetime: "dateTime", timestamp: "instant", time: "time", uuid: "uuid", char: "string", varchar: "string", tinytext: "string", text: "string", mediumtext: "string",
  longtext: "string", enum: "string", set: "string", json: "other", inet4: "other", inet6: "other",
};

async function fromMysql(read: Read): Promise<Found> {
  const tables = new Tables();
  for (const [name, type, comment] of await read(sql`
    SELECT TABLE_NAME, TABLE_TYPE, TABLE_COMMENT FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME`)) {
    // A view has the word VIEW where a table has its comment.
    tables.add(name, { name: String(name), view: type === "VIEW", comment: type === "VIEW" ? undefined : comment });
  }
  for (const [table, name, nullable, type, whole, comment] of await read(sql`
    SELECT TABLE_NAME, COLUMN_NAME, IS_NULLABLE, DATA_TYPE, COLUMN_TYPE, COLUMN_COMMENT FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME, ORDINAL_POSITION`)) {
    const values = type === "enum" ? [...String(whole).matchAll(/'((?:[^']|'')*)'/g)].map(([, value]) => value.replaceAll("''", "'")) : undefined;
    tables.find(table)?.columns.push({
      name: String(name), nullable: nullable === "YES", ...(comment ? { comment: String(comment) } : {}), ...(values ? { values } : {}),
      type: whole === "tinyint(1)" ? "boolean" : MYSQL[String(type).toLowerCase()] ?? "binary",
    });
  }
  for (const columns of grouped(await read(sql`
    SELECT TABLE_NAME, INDEX_NAME, COLUMN_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND NON_UNIQUE = 0 ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX`), 2).values()) {
    const table = tables.find(columns[0][0]);
    // An index on an expression has no column to name.
    if (!table || columns.some(([, , column]) => column === null)) continue;
    if (columns[0][1] === "PRIMARY") table.key = columns.map(([, , column]) => String(column));
    else table.unique.push(columns.map(([, , column]) => String(column)));
  }
  for (const columns of grouped(await read(sql`
    SELECT TABLE_NAME, CONSTRAINT_NAME, REFERENCED_TABLE_NAME, COLUMN_NAME, REFERENCED_COLUMN_NAME FROM information_schema.KEY_COLUMN_USAGE
    WHERE TABLE_SCHEMA = DATABASE() AND REFERENCED_TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME, CONSTRAINT_NAME, ORDINAL_POSITION`), 2).values()) {
    tables.find(columns[0][0])?.links.push({ columns: columns.map(row => String(row[3])), table: String(columns[0][2]), to: columns.map(row => String(row[4])) });
  }
  return { tables: tables.all(), unicode: true };
}

/** SQLite takes any word for a type, so this goes by what the words say. The first that fits counts. */
const SQLITE: [RegExp, Type][] = [
  [/bool/i, "boolean"], [/datetime|timestamp/i, "dateTime"], [/date/i, "date"], [/time/i, "time"], [/int/i, "big"], [/blob|binary/i, "binary"],
  [/char|clob|text|json|uuid/i, "string"], [/real|floa|doub/i, "double"], [/dec|num/i, "decimal"], [/^/, "string"],
];

async function fromSqlite(read: Read): Promise<Found> {
  const tables = new Tables();
  const own = sql`t.schema = 'main' AND t.type IN ('table', 'view') AND t.name NOT LIKE 'sqlite!_%' ESCAPE '!'`;
  for (const [name, type] of await read(sql`SELECT t.name, t.type FROM pragma_table_list t WHERE ${own} ORDER BY t.name`)) tables.add(name, { name: String(name), view: type === "view" });
  const keys = new Map<string, [place: number, name: string][]>();
  for (const [table, name, declared, required, place] of await read(sql`
    SELECT t.name, c.name, c.type, c."notnull", c.pk FROM pragma_table_list t, pragma_table_xinfo(t.name) c WHERE ${own} AND c.hidden <> 1 ORDER BY t.name, c.cid`)) {
    const type = SQLITE.find(([word]) => word.test(String(declared)))![1];
    tables.find(table)?.columns.push({ name: String(name), nullable: !Number(required) && !(Number(place) && type === "big"), type });
    if (Number(place)) keys.set(String(table), [...keys.get(String(table)) ?? [], [Number(place), String(name)]]);
  }
  for (const [table, columns] of keys) tables.find(table)!.key = columns.sort(([a], [b]) => a - b).map(([, name]) => name);
  for (const columns of grouped(await read(sql`
    SELECT t.name, i.name, c.name FROM pragma_table_list t, pragma_index_list(t.name) i, pragma_index_info(i.name) c
    WHERE ${own} AND i."unique" AND NOT i.partial AND i.origin <> 'pk' ORDER BY t.name, i.seq DESC, c.seqno`), 2).values()) {
    if (columns.every(([, , column]) => column !== null)) tables.find(columns[0][0])?.unique.push(columns.map(([, , column]) => String(column)));
  }
  for (const columns of grouped(await read(sql`
    SELECT t.name, f.id, f."table", f."from", f."to" FROM pragma_table_list t, pragma_foreign_key_list(t.name) f WHERE ${own} ORDER BY t.name, f.id DESC, f.seq`), 2).values()) {
    // SQLite ignores case in the names of tables, and may leave out which columns are meant.
    const target = tables.all().find(({ name }) => name.toLowerCase() === String(columns[0][2]).toLowerCase());
    const to = columns.every(row => row[4] !== null) ? columns.map(row => String(row[4])) : target?.key;
    if (target && to) tables.find(columns[0][0])?.links.push({ columns: columns.map(row => String(row[3])), table: target.name, to });
  }
  return { tables: tables.all(), unicode: true };
}
