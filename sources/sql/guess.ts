/** Makes a first mapping from nothing but names, keys and comments. A person can change it afterwards. */
import { LONGEST_CLASS, LONGEST_TERM, type AttributeMapping, type ClassMapping, type LinkMapping, type Mapping } from "./mapping.ts";
import { datatypeOf, type Column, type ForeignKey, type Structure, type Table } from "./structure.ts";

/** Tables that a web framework or a migration tool keeps for itself. */
const FRAMEWORK = /^(django|auth|authtoken|account|socialaccount|admin)_|^(sessions?|alembic_version|flyway_schema_history|ar_internal_metadata|spatial_ref_sys)$|(^|_)migrations?(_lock)?$/i;
const PRIVATE = /passw|passphrase|secret|token|session|e[_-]?mail|credential|(^|_)(pwd|salt)(_|$)|(api|access|private|encryption|signing|ssh|licen[cs]e)[_-]?key/i;

/** In order of preference. A column can also start with the name of its table, such as marker_name. */
const NAMES = ["name", "title", "label", "displayname", "fullname", "longname", "shortname", "symbol", "code", "identifier", "accession", "slug"];
const CODES = /code|accession|identifier|catalog|number|sku|slug|symbol|barcode|(^|_)(ref|no|nr)$/i;
const TEXTS = ["description", "summary", "abstract", "definition", "about"];

const NO_FRAMEWORK = "tables that a framework such as Django keeps for itself";
const NO_KEY = "tables and views without a key, so nothing can point at a row of theirs";
const NO_PRIVATE = "columns whose names sound private, such as password, token or email";
const NO_TEXT = "columns with files, images or other content that isn't text";
const NO_TARGET = "links to a table that is left out";

interface Kept { source: string; table: Table; key: string[]; bare: string; words: string; made: ClassMapping }
interface Source { id: string; structure: Structure }

export function guess(sources: Source[]): { mapping: Mapping; leftOut: Map<string, number> } {
  const leftOut = new Map<string, number>();
  const leave = (reason: string, count = 1) => { if (count) leftOut.set(reason, (leftOut.get(reason) ?? 0) + count); };
  const kept: Kept[] = [], joining: { source: string; table: Table }[] = [];
  for (const { id: source, structure } of sources) {
    const own = structure.tables.filter(table => !FRAMEWORK.test(table.name));
    leave(NO_FRAMEWORK, structure.tables.length - own.length);
    const prefixes = structure.apps.length ? structure.apps.map(app => app + "_") : commonPrefix(own);
    for (const table of own) {
      if (joins(table, own)) {
        joining.push({ source, table });
        continue;
      }
      const usable = (columns: string[]) => columns.length > 0 && columns.every(name => {
        const column = table.columns.find(one => one.name === name);
        return column && column.type !== "binary" && !PRIVATE.test(name);
      });
      const key = [table.key, ...table.unique.filter(columns => columns.every(name => !table.columns.find(one => one.name === name)?.nullable))].find(usable);
      if (!key) {
        leave(NO_KEY);
        continue;
      }
      const prefix = prefixes.find(one => table.name.startsWith(one) && table.name !== one) ?? "";
      kept.push({ source, table, key, bare: table.name.slice(prefix.length), words: "", made: undefined as unknown as ClassMapping });
    }
  }
  const find = (source: string, { schema, table }: Pick<ForeignKey, "schema" | "table">) =>
    kept.find(one => one.source === source && one.table.name === table && one.table.schema === schema);

  for (const one of kept) one.words = words(calledBy(one, kept) ?? one.bare);
  // Tables of one name keep what tells them apart: the prefix, then the schema, then the database.
  for (const longer of [({ table }: Kept) => table.name, ({ table }: Kept) => `${table.schema ?? ""} ${table.name}`, ({ source, bare }: Kept) => `${source} ${bare}`]) {
    const names = kept.map(one => one.words);
    const shared = new Set(names.filter((name, i) => names.indexOf(name) !== i));
    for (const one of kept) if (shared.has(one.words)) one.words = words(longer(one));
  }
  const taken = new Set<string>();
  for (const one of kept) one.made = classOf(one, taken, leave);

  const links: LinkMapping[] = [];
  const add = (from: Kept, called: string, link: Omit<LinkMapping, "id" | "label" | "from">, description?: string) => {
    links.push({ id: unique(`${from.made.id}_${plain(called) || "link"}`, LONGEST_TERM, taken), label: words(called), ...about(description), from: from.made.id, ...link });
  };
  for (const one of kept) {
    for (const link of one.table.links) {
      const target = find(one.source, link);
      if (!target) {
        leave(NO_TARGET);
        continue;
      }
      if (inherits(one, target, link)) {
        one.made.broader = target.made.id;
        for (const field of ["name", "code", "about"] as const) {
          const column = one.table.columns.find(({ name }) => name === one.made[field]);
          if (column) one.made.attributes.push(attributeOf(one.made.id, column, taken));
          delete one.made[field];
        }
        continue;
      }
      const isKey = link.to.join("\0") === target.key.join("\0");
      const comment = link.columns.length === 1 ? one.table.columns.find(({ name }) => name === link.columns[0])?.comment : undefined;
      add(one, link.columns.length === 1 ? stem(link.columns[0]) || target.bare : target.bare, { to: target.made.id, columns: link.columns, ...(isKey ? {} : { toColumns: link.to }) }, comment);
    }
  }
  for (const { source, table } of joining) {
    const ends = table.links.map(link => ({ link, target: find(source, link) }));
    // Django calls the table after the class and the field, such as lab_celltype_markers.
    const [from, to] = ends[1].target && table.name.startsWith(ends[1].target.table.name + "_") && !(ends[0].target && table.name.startsWith(ends[0].target.table.name + "_")) ? ends.reverse() : ends;
    if (!from.target || !to.target) {
      leave(NO_TARGET);
      continue;
    }
    const start = from.target.table.name + "_";
    const called = table.name.startsWith(start) ? table.name.slice(start.length) : table.name;
    add(from.target, called, { to: to.target.made.id, through: { ...(table.schema ? { schema: table.schema } : {}), table: table.name, from: from.link.columns, to: to.link.columns } }, table.comment);
  }
  const title = words(sources.map(({ id }) => id).join(" and "));
  return { mapping: { v: 1, title, base: `https://example.org/${plain(sources[0].id).toLowerCase()}/`, classes: kept.map(({ made }) => made), links }, leftOut };
}

function classOf({ source, table, key, bare, words: label }: Kept, taken: Set<string>, leave: (reason: string, count?: number) => void): ClassMapping {
  const linked = new Set(table.links.flatMap(({ columns }) => columns));
  const own = table.columns.filter(({ name }) => !linked.has(name));
  const open = own.filter(({ name, type }) => !PRIVATE.test(name) && type !== "binary");
  leave(NO_PRIVATE, own.filter(({ name }) => PRIVATE.test(name)).length);
  leave(NO_TEXT, own.filter(({ name, type }) => !PRIVATE.test(name) && type === "binary").length);

  const texts = open.filter(({ type }) => type === "string");
  const squashed = [bare, label].map(squash);
  const called = (column: Column, what: string) => [what, ...squashed.map(table => table + what)].includes(squash(column.name));
  const isUnique = ({ name }: Column) => [table.key, ...table.unique].some(columns => columns.length === 1 && columns[0] === name);
  const name = NAMES.map(what => texts.find(column => called(column, what))).find(Boolean) ?? texts.find(column => /name$/i.test(column.name)) ?? texts.find(isUnique);
  const code = texts.filter(column => column !== name && isUnique(column)).sort((a, b) => Number(CODES.test(b.name)) - Number(CODES.test(a.name)))[0];
  const text = TEXTS.map(what => texts.find(column => called(column, what))).find(column => column && column !== name && column !== code);

  const id = unique(plain(label.replace(/(^|[^\p{L}\p{N}]+)(\p{L})/gu, (_, __, letter: string) => letter.toUpperCase())) || "Class", LONGEST_CLASS, taken);
  const shown = new Set([...key.length === 1 ? key : [], name?.name, code?.name, text?.name]);
  return {
    id, label, ...about(table.comment), source, ...(table.schema ? { schema: table.schema } : {}), table: table.name, key,
    ...(name ? { name: name.name } : {}), ...(code ? { code: code.name } : {}), ...(text ? { about: text.name } : {}),
    attributes: open.filter(column => !shown.has(column.name)).map(column => attributeOf(id, column, taken)),
  };
}

function attributeOf(owner: string, { name, type, comment, values }: Column, taken: Set<string>): AttributeMapping {
  return { id: unique(`${owner}_${plain(name) || "value"}`, LONGEST_TERM, taken), column: name, label: words(name), ...about(comment ?? (values && `One of: ${values.join(", ")}.`)), datatype: datatypeOf(type) };
}
const about = (text?: string) => text?.trim() ? { description: text.trim().slice(0, 4096) } : {};

/** Whether a table does nothing but connect two others. Its own number doesn't count, unless something points at it. */
function joins(table: Table, all: Table[]): boolean {
  if (table.view || table.links.length !== 2) return false;
  const linked = new Set(table.links.flatMap(({ columns }) => columns));
  const extra = table.columns.filter(({ name }) => !linked.has(name));
  const isNumber = extra.length === 0 || extra.length === 1 && table.key.join() === extra[0].name && ["small", "integer", "big", "uuid"].includes(extra[0].type);
  const keyed = table.links.every(link => all.find(({ name, schema }) => name === link.table && schema === link.schema)?.key.join("\0") === link.to.join("\0"));
  const isMeant = all.some(({ links }) => links.some(link => link.table === table.name && link.schema === table.schema));
  return isNumber && keyed && !isMeant;
}

/**
 * Whether both rows are about one thing. A shared key alone could also be a second table with more
 * about it, so this goes by the names that Django and others give the column.
 */
function inherits({ key }: Kept, target: Kept, { columns, to }: ForeignKey): boolean {
  return columns.join("\0") === key.join("\0") && to.join("\0") === target.key.join("\0") && (/_ptr(_id)?$/i.test(columns[0]) || columns.join() === "id" && to.join() === "id");
}

/** What the first part of every name is, if there are several and they all share it. */
function commonPrefix(tables: Table[]): string[] {
  const [first] = tables;
  const prefix = /^[A-Za-z0-9]+_/.exec(first?.name ?? "")?.[0];
  return prefix && tables.length > 1 && tables.every(({ name }) => name.startsWith(prefix) && name !== prefix) ? [prefix] : [];
}

/**
 * How other tables call this one, when it is the same word: cell_type_id for lab_celltype shows
 * where the words end, and antibody_id for antibodies what one of them is called.
 */
function calledBy({ source, table, bare }: Kept, all: Kept[]): string | undefined {
  const names = all.filter(one => one.source === source).flatMap(one => one.table.links)
    .filter(link => link.table === table.name && link.schema === table.schema && link.columns.length === 1).map(({ columns }) => stem(columns[0]));
  const isSame = (name: string) => [name, name + "s", name + "es", name.replace(/y$/i, "ies")].some(form => squash(form) === squash(bare));
  return names.filter(isSame).sort((a, b) => words(b).split(" ").length - words(a).split(" ").length)[0];
}

const stem = (column: string) => column.replace(/([_-](id|ptr|fk|key|code)|(?<=[a-z])I[dD])+$/i, "").replace(/^(id|fk)[_-]/i, "");
const squash = (name: string) => name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** "added_on", "addedOn" and "ADDED_ON" all become "Added on". Shorter words in capitals stay, such as DNA. */
export function words(name: string): string {
  const calm = name === name.toUpperCase() && name.length > 5 ? name.toLowerCase() : name;
  const parts = calm.replace(/(?<=[\p{Ll}\p{N}])(?=\p{Lu}\p{Ll})|(?<=\p{Ll})(?=\p{Lu})/gu, " ").split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const text = parts.map((part, i) => i && /^\p{Lu}\p{Ll}+$/u.test(part) ? part.toLowerCase() : part).join(" ").slice(0, 256);
  return text ? text.replace(/^\p{Ll}(?=\p{Ll}|\s|$)/u, letter => letter.toUpperCase()) : "Unnamed";
}

/** The part of a name that an address and an identifier can hold. */
const plain = (name: string) => name.normalize("NFKD").replace(/\p{M}+/gu, "").replace(/[^A-Za-z0-9]+/g, "_").replace(/^_|_$/g, "");

function unique(id: string, longest: number, taken: Set<string>): string {
  for (let i = 1; ; i++) {
    const end = i > 1 ? `_${i}` : "";
    const next = id.slice(0, longest - end.length).replace(/_$/, "") + end;
    if (!taken.has(next)) {
      taken.add(next);
      return next;
    }
  }
}
