/**
 * How tables become a graph. The same mapping serves a snapshot and the live view. A person can
 * read and change it, so it holds nothing that can't be seen in the database.
 */
import { list, pattern, record, text, type Shape } from "../../contract/check.ts";
import { Unusable } from "../../server/releases.ts";
import type { Datatype } from "../export.ts";
import { name, type Sql } from "./statement.ts";
import { datatypeOf, type Column, type Structure, type Table, type Type } from "./structure.ts";

export interface Mapping {
  v: 1;
  /** What the data as a whole is called. */
  title: string;
  /** Start of every address in a snapshot. It ends with a slash. */
  base: string;
  classes: ClassMapping[];
  links: LinkMapping[];
}
export interface ClassMapping {
  id: string;
  label: string;
  description?: string;
  /** Name of the database that has the table. */
  source: string;
  schema?: string;
  table: string;
  key: string[];
  /** A class whose table has a row with the same key for the same record. Its name, code and text are found there. */
  broader?: string;
  /** Columns with the name of a record, a short code that people know it by, and a text about it. */
  name?: string;
  code?: string;
  about?: string;
  attributes: AttributeMapping[];
}
export interface AttributeMapping { id: string; column: string; label: string; description?: string; datatype: Datatype }
/** `columns` of one table hold what `toColumns` of the other do, or its key if they aren't named. `through` joins two keys instead. */
export interface LinkMapping {
  id: string;
  label: string;
  description?: string;
  from: string;
  to: string;
  columns?: string[];
  toColumns?: string[];
  through?: { schema?: string; table: string; from: string[]; to: string[] };
}

const DATATYPES: readonly string[] = ["string", "integer", "decimal", "double", "boolean", "date", "dateTime", "time"] satisfies Datatype[];
/** These become part of addresses and identifiers, where nothing else is safe. */
const TERM = /^[A-Za-z0-9]+(_[A-Za-z0-9]+)*$/;
/** A record's identifier starts with its class and leaves at least 24 of 64 characters for the key. */
export const LONGEST_CLASS = 40;
export const LONGEST_TERM = 64;
const RESERVED = ["rdf", "rdfs", "owl", "skos", "procyon", "rule"];

const maybe = (check: (value: unknown) => boolean) => (value: unknown) => value === undefined || check(value);
const words = text(1, 256), description = maybe(value => typeof value === "string" && value.length <= 4096);
/** Names in a database can hold nearly anything. */
const place = (value: unknown) => typeof value === "string" && value !== "" && !value.includes("\0");
const columns = (value: unknown) => list(place, 32)(value) && (value as string[]).length > 0 && new Set(value as string[]).size === (value as string[]).length;
const term = (value: unknown) => pattern(TERM)(value) && (value as string).length <= LONGEST_TERM;

const MAPPING: Shape = { v: value => value === 1, title: words, base: pattern(/^https?:\/\/[^\s<>"{}|\\^`#?]+\/$/), classes: Array.isArray, links: Array.isArray };
const CLASS: Shape = {
  id: value => term(value) && (value as string).length <= LONGEST_CLASS && !RESERVED.includes(value as string), label: words, description, source: place, schema: maybe(place), table: place, key: columns,
  broader: maybe(term), name: maybe(place), code: maybe(place), about: maybe(place), attributes: Array.isArray,
};
const ATTRIBUTE: Shape = { id: term, column: place, label: words, description, datatype: value => DATATYPES.includes(value as string) };
const LINK: Shape = { id: term, label: words, description, from: term, to: term, columns: maybe(columns), toColumns: maybe(columns), through: maybe(record) };
const THROUGH: Shape = { schema: maybe(place), table: place, from: columns, to: columns };

/** Checks the file as a whole. A message says which part is wrong, and never repeats what is there. */
export function parseMapping(json: string, file: string): Mapping {
  let value: unknown;
  try { value = JSON.parse(json); } catch { throw new Unusable(`${file}: not valid JSON`); }
  fits(file, value, MAPPING);
  const mapping = value as unknown as Mapping;
  const refuse = (where: string, problem: string): never => { throw new Unusable(`${file}: ${where}: ${problem}`); };
  const classes = new Map<string, ClassMapping>();
  const taken = new Set<string>();
  const claim = (where: string, id: string) => taken.has(id) ? refuse(where, "id is already in use") : taken.add(id);
  mapping.classes.forEach((one, i) => {
    fits(`${file}: classes[${i}]`, one, CLASS);
    claim(`classes[${i}]`, one.id);
    classes.set(one.id, one);
    one.attributes.forEach((attribute, j) => {
      const where = `classes[${i}].attributes[${j}]`;
      fits(`${file}: ${where}`, attribute, ATTRIBUTE);
      if (!attribute.id.startsWith(one.id + "_")) refuse(where, "id must start with the id of its class and an underscore");
      claim(where, attribute.id);
    });
  });
  mapping.classes.forEach(({ id, broader, name, code, about, source, key }, i) => {
    if (broader === undefined) return;
    const chain = [id];
    for (let next: string | undefined = broader; next !== undefined; next = classes.get(next)?.broader) {
      if (chain.includes(next) || !classes.has(next)) return refuse(`classes[${i}]`, "broader must name another class, and never lead back");
      chain.push(next);
    }
    const other = classes.get(broader)!;
    if (other.source !== source || other.key.length !== key.length) refuse(`classes[${i}]`, "a broader class needs a key of the same kind in the same database");
    if (name ?? code ?? about) refuse(`classes[${i}]`, "name, code and about belong to the broader class");
  });
  mapping.links.forEach((link, i) => {
    const where = `links[${i}]`;
    fits(`${file}: ${where}`, link, LINK);
    const [from, to] = [classes.get(link.from), classes.get(link.to)];
    if (!from || !to) return refuse(where, "from and to must be classes of this file");
    if (!link.id.startsWith(from.id + "_")) refuse(where, "id must start with the id of the class it starts from and an underscore");
    claim(where, link.id);
    const { columns, through, toColumns = to.key } = link;
    if (!!columns === !!through) return refuse(where, "needs either columns or through");
    if (through) fits(`${file}: ${where}.through`, through, THROUGH);
    if ((through?.to ?? columns)!.length !== toColumns.length || through && through.from.length !== from.key.length) refuse(where, "has more columns on one side than on the other");
  });
  if (!mapping.classes.length) refuse("classes", "is empty");
  return mapping;
}

/** Says which field is wrong, and never what is in it. */
export function fits(where: string, value: unknown, fields: Shape): asserts value is Record<string, unknown> {
  if (!record(value)) throw new Unusable(`${where}: must be an object`);
  if (Object.keys(value).some(key => !Object.hasOwn(fields, key))) throw new Unusable(`${where}: has a field that Procyon doesn't know`);
  for (const [field, check] of Object.entries(fields)) {
    if (!check(value[field])) throw new Unusable(`${where}: ${field} is ${value[field] === undefined ? "missing" : "not allowed"}`);
  }
}

/** A mapping with what its columns really are. */
export interface Model { title: string; base: string; classes: Class[]; links: Link[] }
export interface Class extends Pick<ClassMapping, "id" | "label" | "description" | "source"> {
  table: Sql;
  key: Column[];
  broader?: Class;
  /** The broadest class. Records are identified by their row in its table, which also has their name. */
  root: Class;
  name?: Column;
  code?: Column;
  about?: Column;
  attributes: Attribute[];
}
/** `type` says how to read the text of a value. It is the column's own, unless the mapping asks for another. */
export interface Attribute extends Omit<AttributeMapping, "column"> { column: Column; type: Type }
export interface Link extends Pick<LinkMapping, "id" | "label" | "description"> {
  from: Class;
  to: Class;
  columns: Column[];
  toColumns: Column[];
  through?: { table: Sql; from: Column[]; to: Column[] };
}

/** Finds everything that the mapping names. A database that doesn't answer now has no structure, and is taken on trust until it does. */
export function bind(mapping: Mapping, structures: ReadonlyMap<string, Structure | undefined>): Model {
  const classes = new Map<string, Class>();
  const finder = (where: string, source: string, schema: string | undefined, table: string) => {
    if (!structures.has(source)) throw new Unusable(`mapping: ${where}: there is no database called that`);
    const structure = structures.get(source);
    const found = structure?.tables.find(one => one.name === table && one.schema === schema);
    if (structure && !found) throw new Unusable(`mapping: ${where}: the table isn't in ${source}, or this user may not read it`);
    return (column: string) => columnOf(where, found, column);
  };
  mapping.classes.forEach((one, i) => {
    const { id, label, description, source, schema, table, key, name: title, code, about, attributes } = one;
    const column = finder(`classes[${i}]`, source, schema, table);
    const made = {
      id, label, description, source, table: schema === undefined ? name(table) : name(schema, table), key: key.map(column),
      name: title === undefined ? undefined : column(title), code: code === undefined ? undefined : column(code), about: about === undefined ? undefined : column(about),
      attributes: attributes.map((attribute): Attribute => {
        const found = column(attribute.column);
        return { ...attribute, column: found, type: datatypeOf(found.type) === attribute.datatype ? found.type : attribute.datatype === "integer" ? "big" : attribute.datatype };
      }),
    } as Class;
    made.root = made;
    classes.set(id, made);
  });
  for (const { id, broader } of mapping.classes) if (broader !== undefined) classes.get(id)!.broader = classes.get(broader);
  for (const one of classes.values()) while (one.root.broader) one.root = one.root.broader;
  const links = mapping.links.map(({ id, label, description, from, to, columns = [], toColumns, through }, i): Link => {
    const where = `links[${i}]`;
    const [start, end] = [mapping.classes.find(one => one.id === from)!, mapping.classes.find(one => one.id === to)!];
    const target = classes.get(to)!;
    const between = through && finder(`${where}.through`, start.source, through.schema, through.table);
    return {
      id, label, description, from: classes.get(from)!, to: target, columns: columns.map(finder(where, start.source, start.schema, start.table)),
      toColumns: toColumns ? toColumns.map(finder(where, end.source, end.schema, end.table)) : target.key,
      ...(through && between ? { through: { table: through.schema === undefined ? name(through.table) : name(through.schema, through.table), from: through.from.map(between), to: through.to.map(between) } } : {}),
    };
  });
  return { title: mapping.title, base: mapping.base, classes: [...classes.values()], links };
}

function columnOf(where: string, table: Table | undefined, column: string): Column {
  if (!table) return { name: column, type: "other", nullable: true };
  const found = table.columns.find(({ name }) => name === column);
  if (!found) throw new Unusable(`mapping: ${where}: a column isn't in the table, or this user may not read it`);
  if (found.type === "binary") throw new Unusable(`mapping: ${where}: a column holds something that can't be shown as text`);
  return found;
}
