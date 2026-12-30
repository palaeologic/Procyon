/** Copies the records and links that a mapping names, all of them as they were at one moment. */
import type { Tables } from "../csv.ts";
import type { Export } from "../export.ts";
import type { Database, Reading } from "./connect.ts";
import type { Class, Link, Model } from "./mapping.ts";
import { lookup, tablesOf } from "./links.ts";
import { at, isRecord, select, texts } from "./query.ts";
import { join, name, sql } from "./statement.ts";
import { identify, literal, nameless, usable } from "./values.ts";

const TYPE = "http://www.w3.org/1999/02/22-rdf-syntax-ns#type";
const GONE = "links to rows that don't exist";

/** `exportOf` names a database. All it gives have the same base, so that a link can lead from one database to another. */
export async function importSql(databases: Database[], model: Model, exportOf: (database: string) => Export): Promise<Tables> {
  const summary: Tables = { classes: model.classes.length, records: 0, links: 0, leftOut: new Map() };
  const leave = (reason: string) => { summary.leftOut.set(reason, (summary.leftOut.get(reason) ?? 0) + 1); };
  const kinds = new Map(databases.map(({ id, kind }) => [id, kind]));
  const terms = define(model, exportOf);
  const address = (one: Class, key: string[]) => exportOf(one.source).address(terms.get(one.root.id)!, identify(one, key).slice(one.root.id.length + 1));

  async function records(one: Class, { parts }: Reading) {
    const kind = kinds.get(one.source)!, to = exportOf(one.source);
    const own = [one.name, one.code, one.about].map(column => column ? texts("t", [column], kind)[0] : sql`NULL`);
    const columns = [...texts("t", one.key, kind), ...own, ...texts("t", one.attributes.map(({ column }) => column), kind)];
    const order = join(one.key.map(column => at("t", column)), ", ");
    for await (const rows of parts(sql`SELECT ${select(columns)} FROM ${one.table} AS t WHERE ${isRecord(one, "t", kind)} ORDER BY ${order}`)) {
      for (const row of rows) {
        const key = row.slice(0, one.key.length) as string[];
        const [title, code, about, ...values] = row.slice(one.key.length);
        const record = address(one, key);
        if (one.root === one) {
          to.record(terms.get(one.id)!, identify(one, key).slice(one.id.length + 1), { label: usable(title) ?? nameless(one, key), code: usable(code), description: usable(about) });
          summary.records++;
        } else {
          to.connect(record, TYPE, terms.get(one.id)!);
        }
        one.attributes.forEach(({ id, type }, i) => {
          const value = literal(values[i], type);
          if (value) to.value(record, terms.get(id)!, value.value, value.datatype);
        });
      }
    }
  }

  async function links(link: Link, near: Reading, far: Reading) {
    const { id, from, to: other, columns, toColumns, through } = link;
    const kind = kinds.get(from.source)!, isOneDatabase = from.source === other.source, to = exportOf(from.source);
    const { tables, where } = tablesOf(link, kind, isOneDatabase ? "LEFT JOIN" : undefined);
    const found = [...texts("a", from.key, kind), ...isOneDatabase ? texts("b", other.key, kind) : through ? texts("t", through.to, kind) : texts("a", columns, kind)];
    const order = join(found.map((_, i) => name("c" + i)), ", ");
    for await (const rows of near.parts(sql`SELECT DISTINCT ${select(found)} FROM ${tables} WHERE ${where} ORDER BY ${order}`)) {
      const pairs = rows.map(row => [row.slice(0, from.key.length), row.slice(from.key.length)] as [string[], string[]]);
      const known = isOneDatabase ? undefined : await lookup(far.rows, other.table, isRecord(other, "t", kinds.get(other.source)!), toColumns, pairs.map(([, value]) => value), other.key, kinds.get(other.source)!);
      for (const [start, end] of pairs) {
        const keys = known ? known.get(JSON.stringify(end)) ?? [] : end[0] === null ? [] : [end];
        if (!keys.length) leave(GONE);
        for (const key of keys) {
          to.connect(address(from, start), terms.get(id)!, address(other, key));
          summary.links++;
        }
      }
    }
  }

  await atOnce(databases, new Map(), async readings => {
    for (const one of model.classes) await records(one, readings.get(one.source)!);
    for (const link of model.links) await links(link, readings.get(link.from.source)!, readings.get(link.to.source)!);
  });
  return summary;
}

/** Says what the classes, attributes and links mean, and gives the address of each. */
function define({ classes, links }: Model, exportOf: (database: string) => Export): Map<string, string> {
  const terms = new Map<string, string>();
  const add = (one: Class): string => {
    const known = terms.get(one.id);
    if (known) return known;
    const to = exportOf(one.source), type = to.class(one.id, one, one.broader && add(one.broader));
    terms.set(one.id, type);
    for (const attribute of one.attributes) terms.set(attribute.id, to.attribute(type, attribute.id.slice(one.id.length + 1), attribute, attribute.datatype));
    return type;
  };
  classes.forEach(add);
  for (const link of links) terms.set(link.id, exportOf(link.from.source).link(terms.get(link.from.id)!, link.id.slice(link.from.id.length + 1), link, terms.get(link.to.id)!));
  return terms;
}

/** Holds one moment open in every database while `work` reads from all of them. */
async function atOnce(databases: Database[], readings: Map<string, Reading>, work: (readings: Map<string, Reading>) => Promise<void>): Promise<void> {
  const [next, ...rest] = databases;
  if (!next) return work(readings);
  return next.moment(reading => atOnce(rest, readings.set(next.id, reading), work));
}
