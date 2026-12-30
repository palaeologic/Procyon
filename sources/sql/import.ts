/** Copies the records and links that a mapping names, all of them as they were at one moment. */
import type { Tables } from "../csv.ts";
import type { Export } from "../export.ts";
import type { Database, Reading } from "./connect.ts";
import type { Class, Link, Model } from "./mapping.ts";
import { at, filled, holds, isRecord, match, select, texts } from "./query.ts";
import { all, join, name, sql } from "./statement.ts";
import { identify, literal, nameless, usable } from "./values.ts";

const TYPE = "http://www.w3.org/1999/02/22-rdf-syntax-ns#type";
const GONE = "links to rows that don't exist";

export async function importSql(databases: Database[], model: Model, to: Export): Promise<Tables> {
  const summary: Tables = { classes: model.classes.length, records: 0, links: 0, leftOut: new Map() };
  const leave = (reason: string) => { summary.leftOut.set(reason, (summary.leftOut.get(reason) ?? 0) + 1); };
  const kinds = new Map(databases.map(({ id, kind }) => [id, kind]));
  const terms = define(model, to);
  const address = (one: Class, key: string[]) => to.address(terms.get(one.root.id)!, identify(one, key).slice(one.root.id.length + 1));

  async function records(one: Class, { parts }: Reading) {
    const kind = kinds.get(one.source)!;
    const own = [one.name, one.code, one.about].map(column => column ? texts("t", [column], kind)[0] : sql`NULL`);
    const columns = [...texts("t", one.key, kind), ...own, ...texts("t", one.attributes.map(({ column }) => column), kind)];
    const order = join(one.key.map(column => at("t", column)), ", ");
    for await (const rows of parts(sql`SELECT ${select(columns)} FROM ${one.table} AS t WHERE ${isRecord(one, "t")} ORDER BY ${order}`)) {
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

  async function links({ id, from, to: other, columns, toColumns, through }: Link, near: Reading, far: Reading) {
    const kind = kinds.get(from.source)!, isOneDatabase = from.source === other.source;
    // The table that holds the values which the other side is found by.
    const start = through ? sql`${through.table} AS t JOIN ${from.table} AS a ON ${match("a", from.key, "t", through.from)}` : sql`${from.table} AS a`;
    const [side, values] = through ? ["t", through.to] : ["a", columns];
    const target = isOneDatabase ? sql`LEFT JOIN ${other.table} AS b ON ${all([match("b", toColumns, side, values), isRecord(other, "b")])}` : sql``;
    const found = [...texts("a", from.key, kind), ...isOneDatabase ? texts("b", other.key, kind) : texts(side, values, kind)];
    const order = join(found.map((_, i) => name("c" + i)), ", ");
    const where = all([isRecord(from, "a"), filled(side, values)]);
    for await (const rows of near.parts(sql`SELECT DISTINCT ${select(found)} FROM ${start} ${target} WHERE ${where} ORDER BY ${order}`)) {
      const ends = rows.map(row => row.slice(from.key.length) as string[]);
      const known = isOneDatabase ? undefined : await keysOf(other, toColumns, ends, far);
      rows.forEach((row, i) => {
        const keys = known ? known.get(JSON.stringify(ends[i])) ?? [] : ends[i][0] === null ? [] : [ends[i]];
        if (!keys.length) leave(GONE);
        for (const key of keys) {
          to.connect(address(from, row.slice(0, from.key.length) as string[]), terms.get(id)!, address(other, key));
          summary.links++;
        }
      });
    }
  }

  /** The records of another database whose columns hold these values, letter for letter. */
  async function keysOf(one: Class, columns: Class["key"], values: string[][], { rows }: Reading) {
    const kind = kinds.get(one.source)!, found = new Map<string, string[][]>();
    const wanted = [...new Map(values.map(value => [JSON.stringify(value), value])).values()];
    for (const row of await rows(sql`SELECT ${select([...texts("t", columns, kind), ...texts("t", one.key, kind)])} FROM ${one.table} AS t WHERE ${all([isRecord(one, "t"), holds("t", columns, wanted, kind)])}`)) {
      const value = JSON.stringify(row.slice(0, columns.length));
      found.set(value, [...found.get(value) ?? [], row.slice(columns.length) as string[]]);
    }
    return found;
  }

  await atOnce(databases, new Map(), async readings => {
    for (const one of model.classes) await records(one, readings.get(one.source)!);
    for (const link of model.links) await links(link, readings.get(link.from.source)!, readings.get(link.to.source)!);
  });
  return summary;
}

/** Says what the classes, attributes and links mean, and gives the address of each. */
function define({ classes, links }: Model, to: Export): Map<string, string> {
  const terms = new Map<string, string>();
  const add = (one: Class): string => {
    const known = terms.get(one.id);
    if (known) return known;
    const type = to.class(one.id, one, one.broader && add(one.broader));
    terms.set(one.id, type);
    for (const attribute of one.attributes) terms.set(attribute.id, to.attribute(type, attribute.id.slice(one.id.length + 1), attribute, attribute.datatype));
    return type;
  };
  classes.forEach(add);
  for (const link of links) terms.set(link.id, to.link(terms.get(link.from.id)!, link.id.slice(link.from.id.length + 1), link, terms.get(link.to.id)!));
  return terms;
}

/** Holds one moment open in every database while `work` reads from all of them. */
async function atOnce(databases: Database[], readings: Map<string, Reading>, work: (readings: Map<string, Reading>) => Promise<void>): Promise<void> {
  const [next, ...rest] = databases;
  if (!next) return work(readings);
  return next.moment(reading => atOnce(rest, readings.set(next.id, reading), work));
}
