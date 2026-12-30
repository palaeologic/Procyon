/**
 * Reads tables that someone saved from a spreadsheet. Each file is a class, each row a record and
 * each column an attribute, or a link when it names records of another file.
 */
import { basename } from "node:path";
import type { Datatype, Export } from "./export.ts";

/** What became of the files, in numbers. The reasons never quote anything from them. */
export interface Tables { classes: number; records: number; links: number; leftOut: Map<string, number> }
/** Safe to print: it names a file or a line, never what is in it. */
export class UnreadableTable extends Error {}

interface Table { name: string; columns: string[]; rows: string[][]; key: number; title: number; byKey: Map<string, string>; byTitle: Map<string, string> }
interface Link { column: number; to: Table; many: boolean }

const KEYS = /^(id|key|code|nr|no|number|identifier|accession)$/i;
const TITLES = /^(name|title|label|symbol|full ?name|display ?name)$/i;
/** Several values in one cell, as people write them. */
const SEVERAL = /\s*[;|]\s*/;

/** `exportOf` is asked once for each file. All it gives have the same base, so that a link can lead from one file to another. */
export async function importCsv(files: string[], exportOf: (file: string) => Export): Promise<Tables> {
  const tables = await Promise.all(files.map(async file => table(basename(file), new TextDecoder("utf-8").decode(await Bun.file(file).arrayBuffer()))));
  const exports = new Map(tables.map((one, i) => [one, exportOf(files[i])]));
  const summary: Tables = { classes: tables.length, records: 0, links: 0, leftOut: new Map() };
  const leave = (reason: string) => { summary.leftOut.set(reason, (summary.leftOut.get(reason) ?? 0) + 1); };
  const classes = new Map(tables.map(one => [one, exports.get(one)!.class(one.name, { label: words(one.name) })]));
  for (const one of tables) {
    const { columns, rows, key, title } = one, to = exports.get(one)!;
    const type = classes.get(one)!;
    const links = new Map(columns.flatMap((_, column) => linkOf(one, column, tables) ?? []).map(link => [link.column, link]));
    const properties = columns.map((column, i) => {
      const link = links.get(i);
      const label = { label: words(link ? stem(column) : column) };
      if (link) return { iri: to.link(type, column, label, classes.get(link.to)!), datatype: "string" as Datatype };
      const datatype = datatypeOf(rows.map(row => row[i]));
      return { iri: to.attribute(type, column, label, datatype), datatype };
    });
    rows.forEach((row, line) => {
      const id = keyOf(one, line);
      // A plain number is no reference that anyone knows a record by.
      const code = key >= 0 && title !== key && !/^\d+$/.test(id) ? id : undefined;
      const record = to.record(type, id, { label: row[title] || `${words(singular(one.name))} ${id}`, code });
      summary.records++;
      row.forEach((cell, i) => {
        if (!cell || i === key || i === title) return;
        const link = links.get(i);
        if (!link) return to.value(record, properties[i].iri, cell, properties[i].datatype);
        for (const part of link.many ? cell.split(SEVERAL) : [cell]) {
          const target = find(link.to, part);
          if (target === undefined) {
            if (part) leave("links to rows that aren't in the files");
            continue;
          }
          to.connect(record, properties[i].iri, to.address(classes.get(link.to)!, target));
          summary.links++;
        }
      });
    });
  }
  return summary;
}

const keyOf = ({ key, rows }: Table, line: number) => key < 0 ? String(line + 1) : rows[line][key];
const find = ({ byKey, byTitle }: Table, text: string) => byKey.get(text) ?? byTitle.get(text.toLowerCase());

function table(file: string, text: string): Table {
  const [columns = [], ...rows] = parse(file, text);
  if (!columns.some(Boolean) || !rows.length) throw new UnreadableTable(`${file}: needs a first row with the names of the columns, and rows below it`);
  if (new Set(columns).size !== columns.length) throw new UnreadableTable(`${file}: two columns have the same name`);
  const wrong = rows.findIndex(row => row.length > columns.length);
  if (wrong >= 0) throw new UnreadableTable(`${file}: row ${wrong + 2} has more cells than there are columns`);
  for (const row of rows) while (row.length < columns.length) row.push("");
  const name = file.replace(/\.[^.]*$/, "");
  const unique = (column: number) => new Set(rows.map(row => row[column])).size === rows.length && rows.every(row => row[column]);
  const own = new RegExp(`^${escape(singular(name))}[ _-]?(id|key|code|nr|no|number)$`, "i");
  const candidates = [...columns.keys()].filter(unique);
  const key = candidates.find(i => KEYS.test(columns[i]) || own.test(columns[i])) ?? candidates.find(i => i === 0) ?? -1;
  const isText = (column: number) => rows.some(row => /\p{L}/u.test(row[column]));
  const title = [...columns.keys()].find(i => TITLES.test(columns[i])) ?? (key >= 0 && isText(key) ? key : candidates.find(isText) ?? key);
  const result: Table = { name, columns, rows, key, title, byKey: new Map(), byTitle: new Map() };
  rows.forEach((row, line) => {
    const id = keyOf(result, line);
    result.byKey.set(id, id);
    if (title >= 0 && row[title]) result.byTitle.set(row[title].toLowerCase(), id);
  });
  return result;
}

/**
 * A column is a link if it is called after another file, or if nearly all of its words are names
 * of rows there. Numbers alone prove nothing: a count of 3 is not row 3.
 */
function linkOf(from: Table, column: number, tables: Table[]): Link | undefined {
  if (column === from.key || column === from.title) return undefined;
  const cells = from.rows.map(row => row[column]).filter(Boolean);
  const parts = cells.flatMap(cell => cell.split(SEVERAL)).filter(Boolean);
  if (!parts.length) return undefined;
  const share = (to: Table, texts: string[]) => texts.filter(text => find(to, text) !== undefined).length / texts.length;
  const wanted = singular(stem(from.columns[column])).toLowerCase();
  const called = tables.find(to => plain(singular(to.name)) === plain(wanted));
  const to = called && share(called, parts) >= 0.5 ? called
    : tables.find(to => to !== from && new Set(parts).size > 1 && parts.every(part => /\p{L}/u.test(part)) && share(to, parts) >= 0.9);
  return to && { column, to, many: share(to, cells) < 1 };
}

function datatypeOf(cells: string[]): Datatype {
  const filled = cells.filter(Boolean);
  const all = (form: RegExp) => filled.length > 0 && filled.every(cell => form.test(cell));
  // A number that starts with a zero is a code, and would lose it.
  if (all(/^-?(0|[1-9]\d{0,17})$/)) return "integer";
  if (all(/^-?(0|[1-9]\d*)(\.\d+)?$/)) return "decimal";
  if (all(/^(true|false)$/)) return "boolean";
  if (all(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/)) return "date";
  return "string";
}

/** RFC 4180, with the separator that the first line uses most. */
function parse(file: string, text: string): string[][] {
  text = text.replace(/^\ufeff/, "");
  const first = text.slice(0, text.search(/[\r\n]|$/)).replace(/"[^"]*"/g, "");
  const separator = [",", ";", "\t"].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  const end = () => { row.push(cell.trim()); cell = ""; };
  for (let i = 0; i < text.length; i++) {
    const letter = text[i];
    if (quoted) {
      if (letter !== '"') cell += letter;
      else if (text[i + 1] === '"') cell += text[i++];
      else quoted = false;
    } else if (letter === '"' && !cell.trim()) {
      quoted = true;
    } else if (letter === separator) {
      end();
    } else if (letter === "\n" || letter === "\r") {
      if (letter === "\r" && text[i + 1] === "\n") i++;
      end();
      if (row.some(Boolean)) rows.push(row);
      row = [];
    } else cell += letter;
  }
  if (quoted) throw new UnreadableTable(`${file}: a quotation mark is never closed`);
  end();
  if (row.some(Boolean)) rows.push(row);
  return rows;
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
/** "marker_id" is about a marker. */
const stem = (column: string) => column.replace(/[ _-]?(id|key|code)$/i, "") || column;
const singular = (name: string) => name.replace(/ies$/i, "y").replace(/(ss|sh|ch|x)es$/i, "$1").replace(/([^s])s$/i, "$1");
/** "cell_types" becomes "Cell types", and names such as mRNA stay as they are. */
const words = (name: string) => name.replace(/[_\s]+/g, " ").trim().replace(/^\p{Ll}(?=\p{Ll}|\s|$)/u, letter => letter.toUpperCase());
