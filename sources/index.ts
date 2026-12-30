/**
 * Every way in that isn't RDF already. Databases, saved tables and GraphQL APIs become N-Triples,
 * which the release step reads like any other file.
 *
 *   bun run import ADDRESS… --to FILE.nt [--mapping FILE] [--write-mapping FILE]
 *                                        [--headers FILE] [--only NAME,…] [--also NAME,…]
 *   bun run import ADDRESS… --to FOLDER/     A file for each source, instead of one for all
 *   bun run import ADDRESS… --write-mapping FILE
 */
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { whereabouts } from "../server/log.ts";
import { Unusable } from "../server/releases.ts";
import { importCsv, UnreadableTable, type Tables } from "./csv.ts";
import { Export } from "./export.ts";
import { importGraphql, parseApi, readHeaders } from "./graphql.ts";
import { words } from "./sql/guess.ts";
import { openDatabases } from "./sql/index.ts";
import { importSql } from "./sql/import.ts";
import { bind } from "./sql/mapping.ts";

const DATABASE = /^([\w-]+=)?(postgres(ql)?|mysql|mariadb|sqlite):/i;
const API = /^([\w-]+=)?https?:/i;
const TABLE = /\.(csv|tsv)$/i;

/**
 * Writes what the databases, tables and the API among some arguments hold into the file `into`.
 * With `apart` that is a folder, where each of them gets a file of its own and stays a source of
 * its own. Returns the arguments with what was written in place of them. RDF files and options of
 * others stay as they are. `say` gets the numbers of what was read and left out.
 */
export async function gather(args: string[], into: string, { apart = false, say = console.log }: { apart?: boolean; say?: Say } = {}): Promise<string[]> {
  const { databases, apis, tables, mapping, writeMapping, headers, only, also, rest } = sort(args);
  if (apis.length > 1) throw new Unusable("Read one API at a time, so that what one needs to know about you never reaches the other");
  if (!apis.length && (headers ?? only ?? also)) throw new Unusable("--headers, --only and --also need the address of an API");
  if (!databases.length && (mapping ?? writeMapping)) throw new Unusable("A mapping needs the address of a database");
  if (!databases.length && !tables.length && !apis.length) return rest;

  const [api] = apis.map(parseApi);
  const asked = { headers: api && readHeaders(headers), only: only?.split(","), also: also?.split(",") };
  const opened = databases.length ? await openDatabases(databases, { mapping, writeMapping }) : undefined;
  // Written under another name first, because the writer would leave the end of a longer file where it was.
  const unfinished = into + ".part";
  rmSync(unfinished, { recursive: true, force: true });
  const base = opened?.mapping.base ?? "https://example.org/tables/";
  // The time of reading by this computer's clock, so that a later copy can replace this one. Swedish dates look like 2026-12-30 21:50.
  const version = new Date().toLocaleString("sv-SE").slice(0, 16).replace(" ", ".").replace(":", "");
  const sinks = new Map<string, Bun.FileSink>();
  const writer = (file: string) => {
    const sink = Bun.file(join(unfinished, file)).writer();
    sinks.set(file, sink);
    return (lines: string) => { sink.write(lines); };
  };
  const together = apart ? undefined : writer("");
  const source = (name: string, title: string, address = base) => {
    if (together) return new Export(address, together);
    // Two sources can have the same name, and not every file system tells "Lab" from "lab".
    const taken = [...sinks.keys()].some(other => other.toLowerCase() === `${name}.nt`.toLowerCase());
    const file = join(taken ? String(sinks.size) : "", name + ".nt");
    mkdirSync(dirname(join(unfinished, file)), { recursive: true });
    const to = new Export(address, writer(file));
    to.about(title, version);
    return to;
  };
  const nameOf = (file: string) => basename(file, extname(file));
  try {
    if (together) {
      const [first, ...others] = [...opened ? [opened.mapping.title] : [], ...api ? [api.title] : [], ...tables.map(nameOf)];
      new Export(base, together).about(others.length < 2 ? [first, ...others].join(" and ") : `${first} and ${others.length} more`, version);
    }
    if (opened) {
      const { databases, mapping, structures } = opened;
      const exports = new Map(databases.map(({ id }) => [id, source(id, databases.length > 1 ? words(id) : mapping.title)]));
      const { leftOut, ...counts } = await importSql(databases, bind(mapping, structures), id => exports.get(id)!);
      report({ ...counts, leftOut: new Map([...opened.leftOut, ...leftOut]) }, say);
    }
    if (tables.length) report(await importCsv(tables, file => source(nameOf(file), nameOf(file))), say);
    // Its classes may have the same names as the others, so it has addresses of its own.
    if (api) report(await importGraphql(api.address, source(api.name, api.title, api.base), asked), say);
    await Promise.all([...sinks.values()].map(sink => sink.end()));
    renameSync(unfinished, into);
  } catch (error) {
    await Promise.all([...sinks.values()].map(sink => sink.end()));
    rmSync(unfinished, { recursive: true, force: true });
    throw error;
  } finally {
    await Promise.all(opened?.databases.map(one => one.close()) ?? []);
  }
  return [...[...sinks.keys()].map(file => apart ? join(into, file) : into), ...rest];
}

/** What each argument is. `rest` has everything that isn't for an import. */
export function sort(args: string[]) {
  const left = [...args];
  const option = (name: string, what = "the name of a file") => {
    const place = left.indexOf(name);
    if (place < 0) return undefined;
    const [, value] = left.splice(place, 2);
    if (!value) throw new Unusable(`${name} needs ${what}`);
    return value;
  };
  const [mapping, writeMapping, headers] = [option("--mapping"), option("--write-mapping"), option("--headers")];
  const [only, also] = [option("--only", "the names of classes, such as Antibody,Marker"), option("--also", "the name of a field, such as Supplier.contactEmail")];
  const [databases, apis, tables] = [DATABASE, API, TABLE].map(kind => left.filter(arg => kind.test(arg)));
  return { mapping, writeMapping, headers, only, also, databases, apis, tables, rest: left.filter(arg => ![DATABASE, API, TABLE].some(kind => kind.test(arg))) };
}

type Say = (text: string) => void;
function report({ classes, records, links, leftOut }: Tables, say: Say) {
  const many = (count: number, one: string, more = one + "s") => `${count.toLocaleString("en-GB")} ${count === 1 ? one : more}`;
  say(`Read ${many(classes, "class", "classes")}, ${many(records, "record")} and ${many(links, "link")}.`);
  tell(leftOut, say);
}
export function tell(leftOut: ReadonlyMap<string, number>, say: Say = console.log) {
  if (leftOut.size) say(["Left out:", ...[...leftOut].map(([reason, count]) => `${count.toLocaleString("en-GB").padStart(9)} ${reason}`)].join("\n"));
}

/** Safe to print. Anything else could quote data, so only the place where it happened is. */
export const isSafe = (error: unknown): error is Error => error instanceof Unusable || error instanceof UnreadableTable;

async function start(args: string[]) {
  const place = args.indexOf("--to");
  const [, file] = place < 0 ? [] : args.splice(place, 2);
  const { databases, apis, tables, writeMapping, mapping, rest } = sort(args);
  if (!file && writeMapping && databases.length && ![...apis, ...tables, ...rest].length) {
    // Live sources need the mapping and no copy of the data.
    const opened = await openDatabases(databases, { mapping, writeMapping });
    await Promise.all(opened.databases.map(one => one.close()));
    tell(opened.leftOut);
    return console.log(`Written to ${writeMapping}.`);
  }
  if (!file || rest.length || ![...databases, ...apis, ...tables].length) {
    throw new Unusable("Say what to read, which is the address of a database or a GraphQL API or a .csv or .tsv file, and where to write it. For example: bun run import postgres://reader@localhost/lab --to lab.nt");
  }
  const apart = file.endsWith("/");
  if (apart && existsSync(file) && readdirSync(file).length) throw new Unusable(`${file}: this folder isn't empty`);
  const files = await gather(args, apart ? file.slice(0, -1) : file, { apart });
  console.log(`Written to ${files.join(", ")}. To look at it: bun run open ${files.join(" ")}`);
}

if (import.meta.main) {
  start(process.argv.slice(2)).then(() => process.exit(0), (error: unknown) => {
    console.error(isSafe(error) ? error.message : whereabouts(error));
    process.exit(1);
  });
}
