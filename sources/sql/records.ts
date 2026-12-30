/** Reads records for one answer: some of them, the next ones in order, how many there are, or everything about a few. */
import type { Item } from "../../contract/explorer.ts";
import { Stopped } from "../../engine/run.ts";
import { Unusable } from "../../server/releases.ts";
import type { Database, Row } from "./connect.ts";
import { byCharacter, inOrder, like, starting, whole } from "./dialect.ts";
import { Family, not, number, type Guard } from "./family.ts";
import type { Class, Model } from "./mapping.ts";
import { at, select, valueFor } from "./query.ts";
import { all, any, join, list, name, Sql, sql, type Kind, type Value } from "./statement.ts";
import type { Column } from "./structure.ts";
import { asText, identify, nameless, parseId, type Ref } from "./values.ts";

export interface Source { id: string; origin: string; database: Database; unicode: boolean }

/** Milliseconds for a count, and for one of several databases. */
const COUNTING = 1500, WAITING = 2000;
/** Records that are read in one statement. */
const PART = 2000;

/** One question: when it has to end, and which databases haven't answered it. */
export class Asking {
  private readonly started = performance.now();

  constructor(private readonly sources: ReadonlyMap<string, Source>, private readonly signal: AbortSignal, readonly missing = new Set<string>()) {}

  /** Without an answer from this database there is no answer at all. */
  async rows(source: string, statement: Sql, signal = this.signal): Promise<Row[]> {
    try {
      return await this.sources.get(source)!.database.rows(statement, signal);
    } catch (error) {
      if (error instanceof Unusable) this.missing.add(source);
      throw error;
    }
  }

  /** Asks several databases at once. One that is slow or away is left out, and the reader hears about it. */
  async each<T>(sources: Iterable<string>, work: (source: string, signal: AbortSignal) => Promise<T>): Promise<T[]> {
    const wanted = [...sources];
    // Alone, it may take all the time there is. Otherwise some has to be left for the others.
    const limit = AbortSignal.timeout(Math.max(WAITING - (performance.now() - this.started), 200));
    const signal = this.sources.size > 1 ? AbortSignal.any([this.signal, limit]) : this.signal;
    const results = await Promise.allSettled(wanted.map(source => work(source, signal)));
    this.signal.throwIfAborted();
    const failed = results.flatMap((result, i) => result.status === "rejected" ? [{ source: wanted[i], error: result.reason as unknown }] : []);
    for (const { source, error } of failed) {
      if (!(error instanceof Unusable) && error !== limit.reason) throw error;
      this.missing.add(source);
    }
    if (failed.length && failed.length === wanted.length) throw new Stopped(failed.some(({ error }) => error === limit.reason) ? "timeout" : "unavailable");
    return results.flatMap(result => result.status === "fulfilled" ? [result.value] : []);
  }

  /** For what an answer can do without. Undefined when it takes too long. */
  async briefly<T>(work: (ask: Asking) => Promise<T>): Promise<T | undefined> {
    const limit = AbortSignal.timeout(COUNTING);
    try {
      return await work(new Asking(this.sources, AbortSignal.any([this.signal, limit]), this.missing));
    } catch (error) {
      if (this.signal.aborted || !limit.aborted) throw error;
      return undefined;
    }
  }

  /** The number that a statement counts, which is exact. */
  async count(source: string, statement: Sql): Promise<number | undefined> {
    const rows = await this.briefly(ask => ask.rows(source, statement));
    return rows && Number(rows[0][0]);
  }
}

/** Records of one family that meet a condition. */
export interface Selection { family: Family; where: Sql }
export interface Found {
  family: Family;
  /** The narrowest class it has a row for. */
  type: Class;
  key: string[];
  id: string;
  label: string;
  code?: string;
  /** Whether the label is a name from its row. */
  isNamed: boolean;
}
/** A record as Explorer shows it, with the text of all its columns. */
export interface Full extends Found { item: Item; texts: Map<Column, string | null> }

/** Where the database's own order goes on: behind a record, or behind a term that has no place in it. */
export interface Place { rank: number; isNamed: boolean; order: string; selection: number; key: string[] }
type Placed = Found & Place;

export class Records {
  readonly families = new Map<string, Family>();
  readonly classes = new Map<string, Class>();
  /** Columns that links are found by, beside a record's own. */
  private readonly linked = new Map<Family, { one: Class; column: Column }[]>();

  constructor(model: Model, private readonly sources: ReadonlyMap<string, Source>, private readonly guard: Guard) {
    for (const one of model.classes) {
      this.classes.set(one.id, one);
      const source = sources.get(one.source)!;
      if (one.root === one) this.families.set(one.id, new Family(one, model.classes, source.database.kind, source.unicode));
    }
    const add = (one: Class, columns: Column[]) => {
      const family = this.of(one), known = this.linked.get(family) ?? [];
      this.linked.set(family, [...known, ...columns.filter(column => !known.some(other => other.one === one && other.column === column)).map(column => ({ one, column }))]);
    };
    for (const { from, to, columns, toColumns, through } of model.links) {
      add(from, through ? from.key : columns);
      add(to, toColumns);
    }
  }

  of = (one: Class) => this.families.get(one.root.id)!;
  kindOf = (source: string): Kind => this.sources.get(source)!.database.kind;
  parse = (id: string) => parseId(id, this.classes);

  /** Key, class, name and code of a record, after its place among the selections. */
  private columns(family: Family, place: number, width: number): Sql[] {
    const nothing = asText(sql`NULL`, { type: "uuid" }, family.kind);
    const { root, kind } = family;
    const own = [root.name, root.code].map(column => column ? family.text(root, column) : nothing);
    return [number(place), family.type, ...own, ...family.keys(), ...Array<Sql>(width - root.key.length).fill(nothing)].map((column, i) => i < 2 ? asText(column, { type: "big" }, kind) : column);
  }

  private found(family: Family, [type, title, code, ...rest]: Row): Found {
    const key = rest.slice(0, family.root.key.length) as string[];
    const label = this.guard.visible(title);
    return { family, type: family.members[Number(type)], key, id: identify(family.root, key), label: label ?? nameless(family.root, key), code: this.guard.visible(code), isNamed: label !== undefined };
  }

  /** Puts selections of one database into one statement, and gives each part its number among all of them. */
  private async united(ask: Asking, selections: readonly Selection[], part: (selection: Selection, columns: Sql[], place: number) => Sql | undefined, more: Sql = sql``) {
    const sources = bySource(selections);
    const rows = await ask.each(sources.keys(), async (source, signal) => {
      const places = sources.get(source)!;
      const width = Math.max(...places.map(i => selections[i].family.root.key.length));
      const parts = places.map(i => part(selections[i], this.columns(selections[i].family, i, width), i)).filter(one => one !== undefined);
      return parts.length ? ask.rows(source, sql`${join(parts, " UNION ALL ")}${more}`, signal) : [];
    });
    return rows.flat();
  }

  /** Any records of these selections, `limit` in each database at most. */
  async some(ask: Asking, selections: readonly Selection[], limit: number): Promise<Found[]> {
    const rows = await this.united(ask, selections, ({ family, where }, columns) => sql`SELECT ${select(columns)} FROM ${family.from} WHERE ${where}`, sql` LIMIT ${limit}`);
    return rows.map(([place, ...row]) => this.found(selections[Number(place)].family, row));
  }

  /**
   * The next records in the order that databases can keep: by how well the text fits, by name in
   * lower case, and then by key. Those without a name of their own come last, so that nobody can
   * tell from its place what a prohibited name begins with.
   */
  async next(ask: Asking, selections: readonly Selection[], wanted: string, after: Place | undefined, limit: number): Promise<Placed[]> {
    const read = async (isNamed: boolean) => {
      const rows = await this.united(ask, selections, ({ family, where }, columns, place) => {
        const { kind, name: title, root } = family;
        if (isNamed && !title || after && !after.isNamed && (isNamed || place < after.selection)) return undefined;
        const shown = title && this.guard.shown(title, kind);
        const order: [Sql, Value][] = [];
        if (isNamed && wanted) order.push([this.rank(family, wanted), after?.rank ?? 0]);
        if (isNamed) order.push([inOrder(sql`lower(${title!})`, kind), after?.order ?? ""]);
        const keys = root.key.map((column, i): [Sql, Value] => [at(family.place(root), column), after?.selection === place ? valueFor(column, after.key[i], kind)! : null]);
        const conditions = [where, ...shown ? [isNamed ? shown : not(shown)] : []];
        // Where names are equal, the records of an earlier selection come first.
        if (after?.isNamed === isNamed) conditions.push(behind(place === after.selection ? [...order, ...keys] : order, place > after.selection));
        const extra = isNamed ? [wanted ? order[0][0] : number(0), sql`lower(${title!})`] : [number(wanted ? 3 : 0), sql`''`];
        return sql`SELECT * FROM (SELECT ${select([...columns, asText(extra[0], { type: "big" }, kind), extra[1]])} FROM ${family.from} WHERE ${all(conditions)} ORDER BY ${join([...order, ...keys].map(([one]) => one), ", ")} LIMIT ${limit}) AS ${name("s" + place)}`;
      });
      return rows.map(([place, ...row]): Placed => {
        const selection = Number(place);
        return { ...this.found(selections[selection].family, row), isNamed, rank: Number(row.at(-2)), order: String(row.at(-1)), selection };
      }).sort((a, b) => a.rank - b.rank || byCharacter(a.order, b.order) || a.selection - b.selection);
    };
    const named = await read(true);
    return named.length >= limit ? named.slice(0, limit) : [...named, ...await read(false)].slice(0, limit);
  }

  /** How well a record fits: 0 for the whole name, 1 for its start, 2 for the start of a word or of the code, 3 for anywhere. */
  private rank({ name: title, code, kind, unicode }: Family, wanted: string): Sql {
    const fits = (text: Sql, pattern: string) => like(text, pattern, kind, unicode);
    const word = [title!, ...code ? [code] : []].map(text => fits(text, "% " + starting(wanted)));
    return sql`CASE WHEN ${fits(title!, whole(wanted))} THEN 0 WHEN ${fits(title!, starting(wanted))} THEN 1 WHEN ${any([...word, ...code ? [fits(code, starting(wanted))] : []])} THEN 2 ELSE 3 END`;
  }

  /** Where a record stands in that order. */
  async placeOf(ask: Asking, { id, family, key }: Found, selections: readonly Selection[], wanted: string): Promise<Place> {
    const selection = selections.findIndex(one => one.family === family), { name: title, kind, root } = family;
    const row = title ? [sql`CASE WHEN ${this.guard.shown(title, kind)} THEN 1 ELSE 0 END`, wanted ? this.rank(family, wanted) : number(0), sql`lower(${title})`] : [number(0)];
    const [[isNamed, rank, order]] = await ask.rows(root.source, sql`SELECT ${select(row)} FROM ${family.from} WHERE ${family.has(this.parse(id)!)}`);
    return Number(isNamed) ? { rank: Number(rank), isNamed: true, order: String(order), selection, key } : { rank: wanted ? 3 : 0, isNamed: false, order: "", selection, key };
  }

  /** How many records there are of each class, narrower ones not included. Undefined where counting takes too long. */
  async counts(ask: Asking, selections: readonly Selection[]): Promise<Map<Class, number | undefined>> {
    const sources = bySource(selections);
    const counted = await ask.each(sources.keys(), source => Promise.all(sources.get(source)!.flatMap(place => {
      const { family: { members, from, type }, where } = selections[place];
      return members.map(async (one, i) => {
        const isOnly = members.length === 1 ? [] : [sql`${type} = ${number(i)}`];
        return [one, await ask.count(source, sql`SELECT count(*) FROM ${from} WHERE ${all([where, ...isOnly])}`)] as const;
      });
    })));
    return new Map(counted.flat());
  }

  /** The number that a statement gives beside the key of each record. */
  async numbers(ask: Asking, root: Class, statement: Sql): Promise<Map<string, number>> {
    return new Map((await ask.rows(root.source, statement)).map(row => [identify(root, row.slice(0, -1) as string[]), Number(row.at(-1))]));
  }

  /** The same as `read` for any number of records, in statements of a size that every database takes. */
  async readMany(ask: Asking, refs: readonly Ref[]): Promise<Map<string, Full>> {
    const parts = Array.from({ length: Math.ceil(refs.length / PART) }, (_, i) => refs.slice(i * PART, (i + 1) * PART));
    return new Map((await Promise.all(parts.map(part => this.read(ask, part)))).flatMap(found => [...found]));
  }

  /** Everything about some records. One that is gone isn't in the answer. */
  async read(ask: Asking, refs: readonly Ref[]): Promise<Map<string, Full>> {
    const families = new Map<Family, Ref[]>();
    for (const ref of refs) families.set(this.of(ref.root), [...families.get(this.of(ref.root)) ?? [], ref]);
    const found = await Promise.all([...families].map(async ([family, refs]) => {
      const { root, members } = family;
      const wanted = [
        ...[root.about].filter(column => column !== undefined).map(column => ({ one: root, column })),
        ...members.flatMap(one => one.attributes.map(({ column }) => ({ one, column }))), ...this.linked.get(family) ?? [],
      ];
      const [, ...own] = this.columns(family, 0, root.key.length);
      const rows = await ask.rows(root.source, sql`SELECT ${select([...own, ...wanted.map(({ one, column }) => family.text(one, column))])} FROM ${family.from} WHERE ${all([family.is(root), family.has(...refs)])}`);
      return rows.map((row): Full => {
        const one = this.found(family, row);
        const texts = new Map(wanted.map(({ column }, i) => [column, row[own.length + i] as string | null]));
        const about = root.about && this.guard.visible(texts.get(root.about));
        return { ...one, texts, item: {
          id: one.id, label: one.label, category: "entity", type: one.type.id, typeLabel: one.type.label, ...(one.code === undefined ? {} : { code: one.code }),
          ...(about === undefined ? {} : { description: about }), graph: root.source,
        } };
      });
    }));
    return new Map(found.flat().map(one => [one.id, one]));
  }
}

/** Positions of the selections in each database. */
function bySource(selections: readonly Selection[]): Map<string, number[]> {
  const sources = new Map<string, number[]>();
  selections.forEach(({ family: { root: { source } } }, i) => sources.set(source, [...sources.get(source) ?? [], i]));
  return sources;
}

/** Behind a row in the order of some expressions, or at it. The first comparison looks superfluous, but SQLite needs it to use an index. */
const behind = (order: readonly [Sql, Value][], orAt: boolean) => !order.length ? sql`1 = 1`
  : all([sql`${order[0][0]} >= ${order[0][1]}`, sql`(${join(order.map(([one]) => one), ", ")}) ${new Sql([orAt ? ">=" : ">"])} (${list(order.map(([, value]) => value))})`]);
