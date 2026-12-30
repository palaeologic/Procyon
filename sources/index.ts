/**
 * Every way in that isn't RDF already. Databases and saved tables become one N-Triples file, which
 * the release step reads like any other.
 *
 *   bun run import ADDRESS… --to FILE.nt [--mapping FILE] [--write-mapping FILE]
 *   bun run import ADDRESS… --write-mapping FILE
 */
import { renameSync, rmSync } from "node:fs";
import { basename, extname } from "node:path";
import { whereabouts } from "../server/log.ts";
import { Unusable } from "../server/releases.ts";
import { importCsv, UnreadableTable, type Tables } from "./csv.ts";
import { Export } from "./export.ts";
import { openDatabases } from "./sql/index.ts";
import { importSql } from "./sql/import.ts";
import { bind } from "./sql/mapping.ts";

const DATABASE = /^([\w-]+=)?(postgres(ql)?|mysql|mariadb|sqlite):/i;
const API = /^([\w-]+=)?https?:/i;
const TABLE = /\.(csv|tsv)$/i;

/**
 * Writes what the databases and tables among some arguments hold into the file `into`. Returns the
 * arguments with that file in place of them. RDF files and options of others stay as they are.
 */
export async function gather(args: string[], into: string): Promise<string[]> {
  const { databases, apis, tables, mapping, writeMapping, rest } = sort(args);
  // An importer for GraphQL APIs belongs here, next to the other two.
  if (apis.length) throw new Unusable("Procyon can't read from a web address yet");
  if (!databases.length && (mapping ?? writeMapping)) throw new Unusable("A mapping needs the address of a database");
  if (!databases.length && !tables.length) return rest;

  const opened = databases.length ? await openDatabases(databases, { mapping, writeMapping }) : undefined;
  // Written under another name first, because the writer would leave the end of a longer file where it was.
  const unfinished = into + ".part";
  rmSync(unfinished, { force: true });
  const sink = Bun.file(unfinished).writer();
  try {
    const names = tables.map(file => basename(file, extname(file)));
    const title = opened?.mapping.title ?? names.slice(0, 2).join(" and ");
    const to = new Export(opened?.mapping.base ?? "https://example.org/tables/", lines => { sink.write(lines); });
    // The time of reading, so that a later copy can replace this one.
    to.about(title, new Date().toISOString().slice(0, 16).replace("T", ".").replace(":", ""));
    if (opened) {
      const { leftOut, ...counts } = await importSql(opened.databases, bind(opened.mapping, opened.structures), to);
      report({ ...counts, leftOut: new Map([...opened.leftOut, ...leftOut]) });
    }
    if (tables.length) report(await importCsv(tables, to));
    await sink.end();
    renameSync(unfinished, into);
  } catch (error) {
    await sink.end();
    rmSync(unfinished, { force: true });
    throw error;
  } finally {
    await Promise.all(opened?.databases.map(one => one.close()) ?? []);
  }
  return [into, ...rest];
}

/** What each argument is. `rest` has everything that isn't for an import. */
export function sort(args: string[]) {
  const left = [...args];
  const option = (name: string) => {
    const place = left.indexOf(name);
    if (place < 0) return undefined;
    const [, file] = left.splice(place, 2);
    if (!file) throw new Unusable(`${name} needs the name of a file`);
    return file;
  };
  const [mapping, writeMapping] = [option("--mapping"), option("--write-mapping")];
  const [databases, apis, tables] = [DATABASE, API, TABLE].map(kind => left.filter(arg => kind.test(arg)));
  return { mapping, writeMapping, databases, apis, tables, rest: left.filter(arg => ![DATABASE, API, TABLE].some(kind => kind.test(arg))) };
}

function report({ classes, records, links, leftOut }: Tables) {
  const many = (count: number, one: string, more = one + "s") => `${count.toLocaleString("en-GB")} ${count === 1 ? one : more}`;
  console.log(`Read ${many(classes, "class", "classes")}, ${many(records, "record")} and ${many(links, "link")}.`);
  tell(leftOut);
}
export function tell(leftOut: ReadonlyMap<string, number>) {
  if (leftOut.size) console.log(["Left out:", ...[...leftOut].map(([reason, count]) => `${count.toLocaleString("en-GB").padStart(9)} ${reason}`)].join("\n"));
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
    throw new Unusable("Say what to read, which is the address of a database or a .csv or .tsv file, and where to write it. For example: bun run import postgres://reader@localhost/lab --to lab.nt");
  }
  await gather(args, file);
  console.log(`Written to ${file}. To look at it: bun run open ${file}`);
}

if (import.meta.main) {
  start(process.argv.slice(2)).then(() => process.exit(0), (error: unknown) => {
    console.error(isSafe(error) ? error.message : whereabouts(error));
    process.exit(1);
  });
}
