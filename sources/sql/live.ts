/**
 * Answers the questions of contract/explorer.ts from databases, each time anew. One engine knows
 * exactly the databases that some readers may see, so it has nothing of the others to give away.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import {
  LIMITS, UNCOUNTED, type Condition, type Count, type Direction, type Fact, type Filters, type Graph, type Group, type GroupKey, type Item, type LinkCondition, type Note,
  type Op, type Outputs, type Page, type Reply, type Request,
} from "../../contract/explorer.ts";
import { TYPE, type Policy } from "../../contract/release.ts";
import type { SavedView, View } from "../../contract/session.ts";
import { digest } from "../../engine/digest.ts";
import { position } from "../../engine/index.ts";
import { UNIT } from "../../engine/places.ts";
import { canonical, valid } from "../../engine/request.ts";
import { Stopped } from "../../engine/run.ts";
import { CATEGORIES } from "../../engine/scope.ts";
import { fold, sortKey } from "../../engine/text.ts";
import { arrange, ENOUGH, mostly, type Holds } from "../../engine/totals.ts";
import { Unusable } from "../../server/releases.ts";
import { byCharacter } from "./dialect.ts";
import { Guard, not, type Family } from "./family.ts";
import { Conditions, ends, leadsTo, tablesOf } from "./links.ts";
import type { Attribute, Class, Link, Model } from "./mapping.ts";
import { shortestPaths } from "./paths.ts";
import { Whereabouts } from "./places.ts";
import { select, texts } from "./query.ts";
import { Asking, Records, type Found, type Full, type Place, type Selection, type Source } from "./records.ts";
import { all, name, sql } from "./statement.ts";
import { byName, linkFact, Terms, valueFact } from "./terms.ts";
import { byKeys, Groupings, type Key } from "./totals.ts";
import { literal } from "./values.ts";

/** Something in a list, with how well it fits what was searched for. Definitions have no `found`. */
interface Row { id: string; label: string; rank: number; found?: Found }
interface Slice { rows: Row[]; hasMore: boolean; total?: number }

/** Counting everything takes the longest, so the numbers in the overview may be a minute old. While a database is away, they are counted again sooner. */
const KEEP = 60_000, KEEP_PART = 5000, COUNT_ALL = 2500;
/** Whole lists of numbers or places that are kept for their next pages. */
const LISTS = 16;

export class LiveEngine {
  /** Changes with the mapping and the databases, and not with their content. */
  readonly snapshot: string;
  private readonly sources: ReadonlyMap<string, Source>;
  private readonly terms: Terms;
  private readonly records: Records;
  private readonly links: ReadonlyMap<string, Link>;
  private readonly attributes: ReadonlyMap<string, { one: Class; attribute: Attribute }>;
  private readonly guard: Guard;
  private readonly groupings: Groupings;
  private readonly whereabouts: Whereabouts;
  private readonly cursors: Cursors;
  private readonly recent = new Map<string, { until: number; value: Promise<unknown>; missing: ReadonlySet<string> }>();
  private readonly lists = new Map<string, { until: number; value: unknown }>();
  private readonly nameless = new Map<Family, { until: number; any: Promise<boolean> }>();

  /** Up to `most` records are read as a whole, and then ranked, counted and ordered exactly like released data. */
  constructor(sources: Source[], { classes, links, ...about }: Model, policy: Policy, secret: string, private readonly most = 5000) {
    this.sources = new Map([...sources].sort((a, b) => a.id < b.id ? -1 : 1).map(source => [source.id, source]));
    const has = ({ source }: Class) => this.sources.has(source);
    const model: Model = { ...about, classes: classes.filter(has), links: links.filter(({ from, to }) => has(from) && has(to)) };
    this.guard = new Guard(policy);
    this.terms = new Terms(model, sources[0]?.id ?? "");
    for (const { id, label, description = "" } of this.terms.items.values()) {
      if (policy.prohibited.predicates.includes(`${model.base}terms#${id}`)) throw new Unusable("The mapping names an attribute or a link that the policy prohibits");
      if (this.guard.visible(`${id}\n${label}\n${description}`) === undefined) throw new Unusable("The mapping has a label or a description that the policy prohibits");
    }
    this.records = new Records(model, this.sources, this.guard);
    this.links = new Map(model.links.map(link => [link.id, link]));
    this.attributes = new Map(model.classes.flatMap(one => one.attributes.map(attribute => [attribute.id, { one, attribute }] as const)));
    this.groupings = new Groupings(this.records, this.links, this.attributes, this.guard);
    this.whereabouts = new Whereabouts(model, this.records, this.links, this.guard);
    this.snapshot = digest(canonical([[...this.sources.values()].map(({ id, origin }) => [id, origin]), this.terms.schema(new Map(), new Map())]));
    this.cursors = new Cursors(secret, this.snapshot);
  }

  /** `signal` ends the work, with the reason that the reader hears. */
  async answer(request: unknown, signal: AbortSignal): Promise<Reply> {
    const ask = new Asking(this.sources, signal);
    let part: Partial<Reply>;
    try {
      if (!valid(request)) throw new Stopped("invalid");
      if (request.snapshot !== undefined && request.snapshot !== this.snapshot) throw new Stopped("expired");
      part = await this.run(request, ask);
      // A number that leaves out a database would be wrong.
      if (ask.missing.size) part = { ...part, complete: false, total: undefined, reason: part.reason ?? "unavailable" };
    } catch (error) {
      const reason = error instanceof Stopped ? error.reason : error instanceof Unusable ? "unavailable" : undefined;
      if (!reason) throw error;
      part = { reason, truncated: ["budget", "bytes", "timeout"].includes(reason) };
    }
    // Numbers from before a database went away would say that it is still there.
    for (const [key, { missing }] of this.recent) if (![...ask.missing].every(source => missing.has(source))) this.recent.delete(key);
    return { v: 1, snapshot: this.snapshot, graphs: this.graphs(ask), stale: false, complete: false, truncated: false, returned: 0, ...part };
  }

  private graphs({ missing }: Asking): Graph[] {
    const sourceAt = new Date().toISOString().slice(0, 19) + "Z";
    return [...this.sources.values()].map(({ id, origin }) => ({
      id, origin, role: "records", kind: "Original", version: "", sourceAt, releasedAt: "", staleAt: "", stale: false, live: true, ...(missing.has(id) ? { missing: true } : {}),
    }));
  }

  private run(request: Request, ask: Asking): Promise<Partial<Reply>> {
    switch (request.op) {
      case "catalog": return this.catalog(request, ask);
      case "schema": return this.schema(ask);
      case "search": return this.search(request, ask);
      case "describe": return this.describe(request, ask);
      case "relationshipCounts": return this.relationshipCounts(request, ask);
      case "expand": return this.expand(request, ask);
      case "definitions": return Promise.resolve(this.definitions(request));
      case "path": return this.path(request, ask);
      case "pattern": return this.pattern(request, ask);
      case "changes": return this.changes(request, ask);
      // Nothing is calculated here, so there is never anything to explain.
      case "explain": throw new Stopped("not-found");
      case "totals": return this.totals(request, ask);
      case "places": return this.places(request, ask);
    }
  }

  // The overview

  private async catalog(request: Request<"catalog">, ask: Asking) {
    const own = await this.remember("records", ask, counting => this.countRecords(counting));
    const contents = (source: string): Count[] => [...this.records.classes.values()].filter(one => one.source === source && own.get(one.id))
      .map(({ id }) => ({ item: this.terms.item(id), count: own.get(id)! })).sort((a, b) => b.count - a.count || byName(a.item, b.item));
    const graphs = this.graphs(ask);
    return this.page<"catalog">(request, graphs.map(({ id }) => ({ id, label: "" })), rows => ({
      entries: rows.map(({ id }) => ({ graph: graphs.find(graph => graph.id === id)!, contents: contents(id) })), types: this.terms.counts(this.withNarrower(own)),
    }));
  }

  private async schema(ask: Asking): Promise<Partial<Reply<"schema">>> {
    const [own, links, contents, places] = await Promise.all([
      this.remember("records", ask, counting => this.countRecords(counting)), this.remember("links", ask, counting => this.countLinks(counting)), this.contents(ask),
      this.remember("places", ask, counting => this.whereabouts.count(counting)),
    ]);
    const data = this.terms.schema(this.withNarrower(own), links, contents, places ?? UNCOUNTED);
    if (data.classes.length + data.relationships.length > 2000) throw new Stopped("budget");
    return { data, returned: 1, total: 1, complete: true };
  }

  private async countRecords(ask: Asking): Promise<Map<string, number>> {
    const counts = await this.records.counts(ask, [...this.records.families.values()].map(family => ({ family, where: family.is(family.root) })));
    return new Map([...counts].map(([{ id }, count]) => [id, count ?? UNCOUNTED]));
  }

  /** Every link counts once, however often a joining table repeats it. */
  private async countLinks(ask: Asking): Promise<Map<string, number>> {
    const counts = await ask.each(this.sources.keys(), source => Promise.all([...this.links.values()].filter(({ from }) => from.source === source).map(async link =>
      [link.id, await (link.to.source === source ? this.countInside(ask, link) : this.countAcross(ask, link)) ?? UNCOUNTED] as const)));
    return new Map([...[...this.links.keys()].map(id => [id, UNCOUNTED] as const), ...counts.flat()]);
  }

  private countInside(ask: Asking, link: Link) {
    const { from, to, through } = link, kind = this.records.kindOf(from.source);
    const { tables, where } = tablesOf(link, kind, "JOIN");
    const pairs = through ? sql`(SELECT DISTINCT ${select([...texts("a", from.key, kind), ...texts("b", to.key, kind)])} FROM ${tables} WHERE ${where}) AS pairs` : sql`${tables} WHERE ${where}`;
    return ask.count(from.source, sql`SELECT count(*) FROM ${pairs}`);
  }

  /** Links into another database, unless there are too many to follow, or it doesn't answer. */
  private countAcross(ask: Asking, { id, from }: Link) {
    const family = this.records.of(from);
    return ask.briefly(async ask => {
      const { numbers } = await this.conditions(ask).neighbours(family, { predicate: id, direction: "out" });
      return ask.count(from.source, sql`SELECT COALESCE(sum(${name("found", "c" + family.root.key.length)}), 0) FROM (${numbers()}) AS found`);
    }).catch((error: unknown) => { if (error instanceof Stopped || error instanceof Unusable) return undefined; throw error; });
  }

  private conditions = (ask: Asking) => new Conditions(ask, this.records, this.guard, this.links, this.attributes);

  /** What each attribute holds, judged by its first values. Those that take too long to find aren't in it. */
  private contents(ask: Asking): Promise<Map<string, Holds>> {
    return this.remember("contents", ask, async looking => {
      const found = await looking.each(this.sources.keys(), source => Promise.all([...this.records.families.values()].filter(({ root }) => root.source === source).map(async family => {
        const { root, from, members } = family, held = members.flatMap(one => one.attributes.map(attribute => ({ one, attribute })));
        const values = ({ attribute: { type } }: typeof held[number], texts: unknown[]) => texts.flatMap(text => this.guard.visible(text) === undefined ? [] : literal(text, type)?.value ?? []).slice(0, ENOUGH);
        const rows = held.length ? await looking.rows(source, sql`SELECT ${select(held.map(({ one, attribute: { column } }) => family.text(one, column)))} FROM ${from} WHERE ${family.is(root)} LIMIT ${2 * ENOUGH}`) : [];
        return Promise.all(held.map(async (one, i): Promise<[string, Holds] | undefined> => {
          let known = values(one, rows.map(row => row[i]));
          // Few of the first records say anything, so others have to be looked for.
          if (known.length < ENOUGH && rows.length === 2 * ENOUGH) {
            const text = family.text(one.one, one.attribute.column);
            const more = await looking.briefly(ask => ask.rows(source, sql`SELECT ${select([text])} FROM ${from} WHERE ${all([family.is(root), this.guard.shown(text, family.kind)])} LIMIT ${ENOUGH}`));
            if (more) known = values(one, more.map(([text]) => text));
          }
          return known.length ? [one.attribute.id, mostly(known)] : undefined;
        }));
      })));
      return new Map(found.flat(2).filter(one => one !== undefined));
    });
  }

  /** Records of a class are those of its narrower classes too. */
  private withNarrower(own: ReadonlyMap<string, number>): Map<string, number> {
    const every = new Map<string, number>();
    for (const [id, count] of own) {
      for (let one = this.records.classes.get(id); one; one = one.broader) every.set(one.id, Math.min((every.get(one.id) ?? 0) + count, UNCOUNTED));
    }
    return every;
  }

  /** Counts once for everyone who asks within a minute, whether or not the first of them waits for it. */
  private async remember<T>(key: string, ask: Asking, count: (ask: Asking) => Promise<T>): Promise<T> {
    let known = this.recent.get(key);
    if (!known || known.until <= Date.now()) {
      const own = new Asking(this.sources, AbortSignal.timeout(COUNT_ALL));
      const fresh = known = { until: Date.now() + KEEP, value: count(own), missing: own.missing };
      this.recent.set(key, fresh);
      fresh.value.then(() => { if (fresh.missing.size) fresh.until = Date.now() + KEEP_PART; }, () => { fresh.until = 0; });
    }
    try {
      return await known.value as T;
    } finally {
      for (const source of known.missing) ask.missing.add(source);
    }
  }

  // Lists of records

  private async search(request: Request<"search">, ask: Asking): Promise<Partial<Reply<"search">>> {
    const { text, type, origin, category } = request.input;
    const asked = text.trim(), wanted = fold(asked);
    const fits = (source: string) => origin === undefined || this.sources.get(source)!.origin === origin;
    const terms = [...this.terms.items.values()].filter(item => type === undefined && (category === undefined || item.category === category) && fits(item.graph)).flatMap((item): Row[] => {
      const rank = item.id === asked ? 0 : wanted ? position(fold(item.label), wanted) : CATEGORIES.indexOf(item.category);
      return rank < 0 ? [] : [{ id: item.id, label: item.label, rank }];
    });
    const families = category === undefined || category === "entity" ? [...this.records.families.values()].filter(({ root }) => fits(root.source)) : [];
    const everywhere = await Promise.all(families.map(async (family): Promise<Selection> =>
      ({ family, where: all([family.is(family.root), ...wanted ? [family.mentions(wanted, this.guard, family.couldBeGiven(wanted) && await this.mayBeNameless(family))] : []]) })));

    const few = await this.few(ask, everywhere);
    if (few && wanted) {
      const ref = this.records.parse(asked);
      const exact = ref && families.includes(this.records.of(ref.root)) ? [...(await this.records.read(ask, [ref])).values()] : [];
      few.push(...exact.filter(({ id }) => !few.some(one => one.id === id)));
    }
    const counts = few ? countBy(few.filter(one => this.rank(one, asked, wanted) >= 0)) : await this.countEach(ask, everywhere);
    const types = [...counts].map(([{ id }, count]) => ({ item: this.terms.item(id), count })).sort((a, b) => b.count - a.count || byName(a.item, b.item));
    const narrowed = type === undefined ? few : few?.filter(one => isWithin(one.type, type));
    const { rows, hasMore, total } = await this.list(request, ask, this.within(everywhere, type), { few: narrowed, asked, wanted, terms });
    const items = await this.items(ask, rows);
    return this.finish<"search">(request, rows.filter(({ id }) => items.has(id)), hasMore, total, rows => ({ items: rows.map(({ id }) => items.get(id)!), types }));
  }

  /**
   * Whether there are records of this family without a name to show. Finding out takes longer than one
   * search, so the first goes on as if there were some. Others wait for it instead of doing the same.
   */
  private async mayBeNameless(family: Family): Promise<boolean> {
    const known = this.nameless.get(family);
    if (known && known.until > Date.now()) return known.any;
    const { root, name: title, kind, from } = family;
    if (!title) return true;
    const look = new Asking(this.sources, AbortSignal.timeout(COUNT_ALL)).briefly(ask => ask.rows(root.source, sql`SELECT 1 FROM ${from} WHERE ${all([family.is(root), not(this.guard.shown(title, kind))])} LIMIT 1`));
    this.nameless.set(family, { until: Date.now() + KEEP, any: look.then(rows => rows?.length !== 0, () => true) });
    return true;
  }

  private async expand(request: Request<"expand">, ask: Asking): Promise<Partial<Reply<"expand">>> {
    const { id, predicate, direction } = request.input;
    const near = await this.one(ask, id);
    const link = this.links.get(predicate);
    if (!link && !this.terms.items.has(predicate)) throw new Stopped("not-found");
    const selections = link ? await this.along(ask, near, link, direction, request.input) : [];
    const { rows, hasMore, total } = await this.list(request, ask, selections);
    const items = await this.items(ask, rows);
    return this.finish<"expand">(request, rows.filter(({ id }) => items.has(id)), hasMore, total, rows => ({
      edges: rows.map(({ id }) => this.fact(link!, ...direction === "out" ? [near.item, items.get(id)!] as const : [items.get(id)!, near.item] as const)),
    }));
  }

  private async pattern(request: Request<"pattern">, ask: Asking): Promise<Partial<Reply<"pattern">>> {
    const { type, where, within, at } = request.input;
    const conditions = this.conditions(ask), matching = await this.matching(conditions, type, where), { family } = matching;
    if (within?.of !== undefined) this.relationship(within.of);
    const about = [
      ...within ? [await this.groupings.isIn(conditions, family, within, async id => (await this.records.read(ask, [this.records.parse(id)!])).size > 0)] : [],
      ...at ? [await this.whereabouts.isAt(conditions, family, at)] : [],
    ];
    const { rows, hasMore, total } = await this.list(request, ask, [{ family, where: all([matching.where, ...about]) }]);
    const records = await this.records.read(ask, refsOf(rows));
    const counts = await Promise.all(where.filter((condition): condition is LinkCondition => "direction" in condition).map(async condition =>
      condition.count === "none" || !records.size ? undefined : this.records.numbers(ask, family.root, (await conditions.neighbours(family, condition)).numbers([...records.values()]))));
    return this.finish<"pattern">(request, rows.filter(({ id }) => records.has(id)), hasMore, total, rows => ({
      matches: rows.map(({ id }) => ({ item: records.get(id)!.item, counts: counts.map(found => found?.get(id) ?? 0), ...(within?.of === undefined ? {} : { values: this.valuesOf(records.get(id)!, within.of) }) })),
    }));
  }

  /** Records of a class that meet every condition. */
  private async matching(conditions: Conditions, type: string, where: Condition[]): Promise<Selection> {
    const one = this.records.classes.get(type);
    if (!one) throw new Stopped("not-found");
    const family = this.records.of(one);
    return { family, where: all([family.is(family.root), family.is(one), await conditions.all(family, where)]) };
  }

  private relationship(id: string) {
    if (!this.links.has(id) && !this.attributes.has(id)) throw new Stopped("not-found");
  }

  /** What a record states for an attribute, which can be of another class. */
  private valuesOf({ family, texts }: Full, id: string): string[] {
    const { one, attribute } = this.attributes.get(id) ?? {}, text = attribute && one?.root === family.root ? texts.get(attribute.column) : undefined;
    return this.guard.visible(text) === undefined ? [] : [literal(text, attribute!.type)?.value ?? []].flat();
  }

  // Numbers and places

  private async totals(request: Request<"totals">, ask: Asking): Promise<Partial<Reply<"totals">>> {
    const { type, where, of, by, keep, order } = request.input;
    if (of !== undefined) this.relationship(of);
    else if ([order, keep?.measure].some(measure => measure && measure !== "records")) throw new Stopped("invalid");
    const holds = of === undefined ? undefined : (await this.contents(ask)).get(of) === "dates" ? "dates" : "numbers";
    const { whole, groups, repeated } = await this.kept(request, async () => this.groupings.count(ask, await this.matching(this.conditions(ask), type, where), by, of, holds));
    const rows = arrange(groups, request.input, holds, byKeys).map(group => ({ group, id: digest(JSON.stringify(group.key.map(key => "none" in key ? { none: key.none } : "value" in key ? { value: key.value } : key.id))).slice(0, 32), label: "" }));
    const part = this.cut(request, rows);
    const items = await this.records.read(ask, part.rows.flatMap(({ group }) => group.key.flatMap(key => "id" in key && key.ref || [])));
    const named = (key: Key): GroupKey => {
      if (!("id" in key)) return "none" in key ? { none: key.none } : { value: key.value };
      const item = key.ref ? items.get(key.id)?.item : this.terms.item(key.id);
      // It was deleted a moment ago, so the numbers are wrong already.
      if (!item) throw new Stopped("expired");
      return { item };
    };
    return this.finish<"totals", (typeof rows)[number]>(request, part.rows, part.hasMore, part.total, rows => ({
      ...(holds ? { holds } : {}), whole, groups: groups.length, repeated, rows: rows.map(({ group: { key, totals } }) => ({ key: key.map(named), totals })),
    }));
  }

  private async places(request: Request<"places">, ask: Asking): Promise<Partial<Reply<"places">>> {
    const { input } = request;
    const { places, ...counts } = await this.kept(request, async () => "ids" in input ? this.whereabouts.named(ask, await this.namedIn(ask, input.ids))
      : this.whereabouts.all(ask, await this.matching(this.conditions(ask), input.type, input.where), this.most));
    const part = this.cut(request, places.map(place => ({ place, id: place.spot.join("_"), label: "" })));
    const items = await this.records.read(ask, part.rows.flatMap(({ place: { of, first } }) => [of.ref, first.ref]));
    const item = ({ id }: { id: string }) => {
      const found = items.get(id);
      if (!found) throw new Stopped("expired");
      return found.item;
    };
    return this.finish<"places", (typeof part.rows)[number]>(request, part.rows, part.hasMore, part.total, rows => ({
      places: rows.map(({ place: { spot: [latitude, longitude], of, first, by, ...place } }) => ({ latitude: latitude / UNIT, longitude: longitude / UNIT, of: item(of), ...place, first: item(first), by: by.map(({ id }) => this.terms.item(id)) })), ...counts,
    }));
  }

  /** The records that some identifiers name, by family. */
  private async namedIn(ask: Asking, ids: string[]): Promise<Selection[]> {
    const found = [...(await this.records.read(ask, ids.flatMap(id => this.records.parse(id) ?? []))).values()];
    if (!found.length) throw new Stopped("not-found");
    return [...new Set(found.map(({ family }) => family))].map(family => ({ family, where: all([family.is(family.root), family.has(...found.filter(one => one.family === family).map(({ key }) => ({ root: family.root, key })))]) }));
  }

  /** A whole list, for the pages after the first. The first is always worked out anew. */
  private async kept<T>(request: Request, work: () => Promise<T>): Promise<T> {
    const { cursor, limit: _, ...question } = request.input as Page;
    const key = canonical([request.op, question]), known = this.lists.get(key);
    if (cursor !== undefined && known && known.until > Date.now()) return known.value as T;
    const value = await work();
    this.lists.delete(key);
    this.lists.set(key, { until: Date.now() + KEEP, value });
    for (const oldest of this.lists.keys()) if (this.lists.size > LISTS) this.lists.delete(oldest);
    return value;
  }

  /** Selections, limited to a class. One that this reader has no such class of matches nothing. */
  private within(selections: Selection[], type: string | undefined): Selection[] {
    if (type === undefined) return selections;
    const one = this.records.classes.get(type);
    return selections.filter(({ family }) => family.root === one?.root).map(({ family, where }) => ({ family, where: all([where, family.is(one!)]) }));
  }

  /** What a link leads to from one record, with the filters of a reader. */
  private async along(ask: Asking, near: Full, link: Link, direction: Direction, { type, origin, kind }: Filters): Promise<Selection[]> {
    const { near: start, far } = ends(link, direction);
    if (kind === "Calculated" || !isWithin(near.type, start.id) || origin !== undefined && this.sources.get(link.from.source)!.origin !== origin) return [];
    const where = await leadsTo(ask, this.records, link, direction, near);
    return where ? this.within([{ family: this.records.of(far), where }], type) : [];
  }

  /** All records of some selections, or undefined when there are too many to look at each. */
  private async few(ask: Asking, selections: Selection[]): Promise<Found[] | undefined> {
    const found = await this.records.some(ask, selections, this.most + 1);
    return found.length > this.most ? undefined : found;
  }

  private rank({ id, label, code }: Found, asked: string, wanted: string): number {
    return id === asked ? 0 : wanted ? position(fold(code === undefined ? label : `${label}\n${code}`), wanted) : 0;
  }

  /**
   * One page. Few records are read as a whole and put in the order of released data. With more,
   * the database keeps the order, and the total is counted beside it if that is quick enough.
   */
  private async list(request: Request, ask: Asking, selections: Selection[],
                     { few, asked = "", wanted = "", terms = [] }: { few?: Found[]; asked?: string; wanted?: string; terms?: Row[] } = {}): Promise<Slice> {
    const { cursor, limit = LIMITS.page } = request.input as Page;
    const after = this.cursors.open(request, cursor);
    const found = few ?? await this.few(ask, selections);
    if (found) {
      const rows = found.map((one): Row => ({ id: one.id, label: one.label, rank: this.rank(one, asked, wanted), found: one })).filter(({ rank }) => rank >= 0);
      const keys = new Map([...rows, ...terms].map(row => [row, sortKey(row.label)]));
      const sorted = [...keys].sort(([a, x], [b, y]) => a.rank - b.rank || (x < y ? -1 : x > y ? 1 : a.id < b.id ? -1 : 1)).map(([row]) => row);
      const start = after ? sorted.findIndex(({ id, label }) => id === after.id && after.fits(label)) + 1 : 0;
      if (after && !start) throw new Stopped("expired");
      return { rows: sorted.slice(start, start + limit), hasMore: sorted.length > start + limit, total: sorted.length };
    }
    const place = after && await this.placeOf(ask, after, selections, terms, wanted);
    // With nothing to search for, definitions come behind all records.
    const isPast = !wanted && !!place && place.rank > 0;
    const [next, counts] = await Promise.all([isPast ? [] : this.records.next(ask, selections, wanted, place, limit + 1), this.countEach(ask, selections)]);
    const placed = terms.map((row): Row & Place => ({ ...row, ...placeOfTerm(row) }));
    const rows = [...placed.filter(row => !place || inPlace(place, row) < 0), ...next].sort(inPlace);
    const numbers = [...counts.values()];
    return {
      rows: rows.slice(0, limit).map(row => "family" in row ? { id: row.id, label: row.label, rank: row.rank, found: row } : row), hasMore: rows.length > limit,
      ...(numbers.includes(UNCOUNTED) ? {} : { total: numbers.reduce((sum, count) => sum + count, terms.length) }),
    };
  }

  private async placeOf(ask: Asking, after: { id: string; fits: (label: string) => boolean }, selections: Selection[], terms: Row[], wanted: string): Promise<Place> {
    const term = terms.find(({ id }) => id === after.id);
    if (term && after.fits(term.label)) return placeOfTerm(term);
    const ref = this.records.parse(after.id);
    const [record] = ref ? (await this.records.read(ask, [ref])).values() : [];
    // Behind a record that is gone or has another name by now, nobody can go on.
    if (!record || !after.fits(record.label)) throw new Stopped("expired");
    return this.records.placeOf(ask, record, selections, wanted);
  }

  private async countEach(ask: Asking, selections: Selection[]): Promise<Map<Class, number>> {
    return new Map([...await this.records.counts(ask, selections)].filter(([, count]) => count !== 0).map(([one, count]) => [one, count ?? UNCOUNTED]));
  }

  /** What a page shows of each of its rows. A record that was deleted a moment ago isn't in it. */
  private async items(ask: Asking, rows: Row[]): Promise<Map<string, Item>> {
    const records = await this.records.read(ask, refsOf(rows));
    return new Map([...rows.flatMap(({ id, found }) => found ? [] : [[id, this.terms.item(id)] as const]), ...[...records].map(([id, { item }]) => [id, item] as const)]);
  }

  // One record

  /** A record, or the same answer for one that is hidden and one that never was. */
  private async one(ask: Asking, id: string): Promise<Full> {
    // Definitions have a page of their own, and no links that could be followed from here.
    if (this.terms.items.has(id)) throw new Stopped("unsupported");
    const ref = this.records.parse(id);
    const [found] = ref ? (await this.records.read(ask, [ref])).values() : [];
    if (!found) throw new Stopped("not-found");
    return found;
  }

  private async describe(request: Request<"describe">, ask: Asking): Promise<Partial<Reply<"describe">>> {
    const { item, type, family: { root }, texts } = await this.one(ask, request.input.id);
    const chain: Class[] = [];
    for (let one: Class | undefined = type; one; one = one.broader) chain.push(one);
    let withheld = [root.name, root.code, root.about].filter(column => column && this.isWithheld(texts.get(column))).length;
    const attributes = chain.flatMap(({ attributes }) => attributes).flatMap(({ id, column, type }): (Fact & { row: string })[] => {
      const text = texts.get(column);
      if (this.isWithheld(text)) withheld++;
      const value = this.guard.visible(text) === undefined ? undefined : literal(text, type);
      return value ? [{ ...valueFact(root.source, item, this.terms.item(id), value.value, value.datatype === "string" ? "" : value.datatype), row: id }] : [];
    }).sort((a, b) => byName(a.predicate, b.predicate));
    const types = chain.map(({ id }) => linkFact(root.source, item, this.terms.item(TYPE), this.terms.item(id))).sort((a, b) => byName(a.object as Item, b.object as Item));
    const notes: Note[] = withheld ? [{ graph: root.source, reason: "other", text: `The policy of this server keeps ${withheld === 1 ? "one text" : `${withheld} texts`} of this record from being shown.` }] : [];
    const facts = new Map(attributes.map(({ row, ...fact }) => [row, fact]));
    const rows = [...types.map(({ object }) => (object as Item).id), ...notes.map(() => "note"), ...facts.keys()].map(id => ({ id, label: "" }));
    return this.page<"describe">(request, rows, rows => {
      const shown = new Set(rows.map(({ id }) => id));
      return { item, types: types.filter(({ object }) => shown.has((object as Item).id)), notes: shown.has("note") ? notes : [], attributes: rows.flatMap(({ id }) => facts.get(id) ?? []) };
    });
  }

  private isWithheld = (text: string | null | undefined) => !!text?.trim() && this.guard.visible(text) === undefined;

  private async relationshipCounts(request: Request<"relationshipCounts">, ask: Asking): Promise<Partial<Reply<"relationshipCounts">>> {
    const near = await this.one(ask, request.input.id);
    const sides = [...this.links.values()].flatMap(link => (["out", "in"] as const).map(direction => ({ link, direction })));
    const groups = await Promise.all(sides.map(async ({ link, direction }): Promise<Group[]> => {
      try {
        const [selection] = await this.along(ask, near, link, direction, request.input);
        if (!selection) return [];
        const { family: { root, from, type, members }, where } = selection;
        // By class, so that the one they all share can be named.
        const counts = await ask.briefly(ask => ask.rows(root.source, sql`SELECT ${type}, count(*) FROM ${from} WHERE ${where} GROUP BY 1`));
        if (counts?.length === 0) return [];
        const [shared, ...others] = counts?.map(([member]) => members[Number(member)]) ?? [];
        return [{
          predicate: this.terms.item(link.id), direction, count: counts?.reduce((sum, [, count]) => sum + Number(count), 0) ?? UNCOUNTED, kinds: ["Original"],
          ...(shared && !others.length ? { type: this.terms.item(shared.id) } : {}),
        }];
      } catch (error) {
        // The other end may be in a database that doesn't answer. The rest of the links still counts.
        if (error instanceof Unusable && ends(link, direction).far.source !== near.family.root.source) return [];
        throw error;
      }
    }));
    const sorted = groups.flat().sort((a, b) => (a.direction === b.direction ? 0 : a.direction === "out" ? -1 : 1) || byName(a.predicate, b.predicate));
    const key = ({ direction, predicate }: Group) => `${direction}.${predicate.id}`;
    return this.page<"relationshipCounts">(request, sorted.map(group => ({ id: key(group), label: "" })), rows => ({ item: near.item, groups: rows.map(({ id }) => sorted.find(group => key(group) === id)!) }));
  }

  private async path(request: Request<"path">, ask: Asking): Promise<Partial<Reply<"path">>> {
    const { from, to, hops, kind } = request.input;
    const [start, end] = await Promise.all([this.one(ask, from), this.one(ask, to)]);
    const { paths: all, found } = await shortestPaths(ask, this.records, kind === "Calculated" ? [] : [...this.links.values()], start, end, hops);
    const item = (id: string) => found.get(id)!.item;
    const paths = all.slice(0, LIMITS.paths).map(steps => steps.map(({ link, subject, object }) => this.fact(link, item(subject), item(object))));
    const more = all.length > paths.length;
    return { data: { paths }, returned: paths.length, complete: !more, truncated: more, ...(more ? { reason: "page" } : { total: paths.length }) };
  }

  private fact(link: Link, subject: Item, object: Item): Fact {
    return linkFact(link.from.source, subject, this.terms.item(link.id), object);
  }

  private definitions(request: Request<"definitions">) {
    const item = this.terms.items.get(request.input.id);
    if (!item) throw new Stopped("not-found");
    const facts = this.terms.definitions(item.id);
    return this.page<"definitions">(request, facts.map((_, i) => ({ id: String(i), label: "" })), rows => ({ item, facts: rows.map(({ id }) => facts[Number(id)]), notes: [] }));
  }

  /** A database only knows how things are now, so there is nothing to compare with. */
  private async changes({ input: { id } }: Request<"changes">, ask: Asking): Promise<Partial<Reply<"changes">>> {
    if (id !== undefined && !this.terms.items.has(id)) await this.one(ask, id);
    return { data: { before: [], changes: [] }, returned: 0, total: 0, complete: true };
  }

  // Pages

  /** The rows of one page, from a list that is there as a whole. */
  private cut<R extends { id: string; label: string }>(request: Request, rows: R[]): { rows: R[]; hasMore: boolean; total: number } {
    const { cursor, limit = LIMITS.page } = request.input as Page;
    const after = this.cursors.open(request, cursor);
    const start = after ? rows.findIndex(({ id, label }) => id === after.id && after.fits(label)) + 1 : 0;
    if (after && !start) throw new Stopped("expired");
    return { rows: rows.slice(start, start + limit), hasMore: rows.length > start + limit, total: rows.length };
  }

  private page<K extends Op>(request: Request, rows: { id: string; label: string }[], build: (rows: { id: string }[]) => Outputs[K]): Partial<Reply<K>> {
    const part = this.cut(request, rows);
    return this.finish(request, part.rows, part.hasMore, part.total, build);
  }

  /** Builds a reply that isn't too large. A cursor names the last row in it. */
  private finish<K extends Op, R extends { id: string; label: string } = Row>(request: Request, rows: R[], hasMore: boolean, total: number | undefined, build: (rows: R[]) => Outputs[K]): Partial<Reply<K>> {
    for (let reason: "page" | "bytes" = "page"; ; reason = "bytes") {
      const last = rows.at(-1), more = hasMore && !!last;
      const reply: Partial<Reply<K>> = {
        data: build(rows), returned: rows.length, ...(total === undefined ? {} : { total }), complete: !more, truncated: more, ...(more ? { reason, next: this.cursors.issue(request, last) } : {}),
      };
      if (Buffer.byteLength(JSON.stringify(reply)) <= LIMITS.bytes - 64 * 1024) return reply;
      if (rows.length <= 1) throw new Stopped("bytes");
      rows = rows.slice(0, Math.floor(rows.length / 2));
      hasMore = true;
    }
  }

  // Saved views

  /** The part of a saved view that a reader can follow, as for released data. Undefined when it starts from a record that isn't there for them. */
  async visible(view: View, signal: AbortSignal): Promise<View | undefined> {
    const { seed, steps, path, positions = {}, hidden = [] } = view;
    const ids = [seed, ...steps.map(({ id }) => id), ...path ? [path.from, path.to] : [], ...Object.keys(positions), ...hidden];
    const found = await this.records.read(new Asking(this.sources, signal), [...new Set(ids)].flatMap(id => this.records.parse(id) ?? []));
    if (!found.has(seed)) return undefined;
    const kept = Object.entries(positions).filter(([id]) => found.has(id)), left = hidden.filter(id => found.has(id));
    return {
      v: 1, seed, layout: view.layout, table: view.table,
      steps: steps.filter(({ id, predicate, direction }) => {
        const [record, link] = [found.get(id), this.links.get(predicate)];
        return record && link && isWithin(record.type, ends(link, direction).near.id);
      }),
      ...(path && found.has(path.from) && found.has(path.to) ? { path } : {}), ...(kept.length ? { positions: Object.fromEntries(kept) } : {}), ...(left.length ? { hidden: left } : {}),
    };
  }

  /** Saved views by what their start is called now. */
  async named(views: { id: string; view: View; shared: boolean; savedAt: string }[], signal: AbortSignal): Promise<SavedView[]> {
    const seen = await Promise.all(views.map(({ view }) => this.visible(view, signal)));
    const seeds = await this.records.read(new Asking(this.sources, signal), seen.flatMap(view => view && this.records.parse(view.seed) || []));
    return views.flatMap(({ id, shared, savedAt }, i) => {
      const view = seen[i], label = view && seeds.get(view.seed)?.label;
      return label === undefined ? [] : [{ id, label, steps: view!.steps.length, shared, savedAt }];
    });
  }
}

const refsOf = (rows: readonly Row[]) => rows.flatMap(({ found }) => found ? [{ root: found.family.root, key: found.key }] : []);

function isWithin(one: Class, type: string): boolean {
  for (let next: Class | undefined = one; next; next = next.broader) if (next.id === type) return true;
  return false;
}

function countBy(found: Found[]): Map<Class, number> {
  const counts = new Map<Class, number>();
  for (const { type } of found) counts.set(type, (counts.get(type) ?? 0) + 1);
  return counts;
}

/** Definitions come before records of the same name, and among themselves by identifier. */
const placeOfTerm = ({ id, label, rank }: Row): Place => ({ rank, isNamed: true, order: label.toLowerCase(), selection: -1, key: [id] });
/** The order that databases can keep, for rows that come from several of them. Within one, they are in it already. */
const inPlace = (a: Place, b: Place) => a.rank - b.rank || Number(b.isNamed) - Number(a.isNamed) || byCharacter(a.order, b.order) || a.selection - b.selection
  || (a.selection < 0 ? byCharacter(a.key[0], b.key[0]) : 0);

const MINUTES = 10;
const now = () => Math.floor(Date.now() / 60_000);

/**
 * A cursor names the last thing on a page and when it expires. Its signature ties it to one
 * question, and to the name that thing had, so a page never goes on from somewhere else.
 */
class Cursors {
  constructor(private readonly secret: string, private readonly snapshot: string) {}

  private sign({ op, input }: Request, id: string, label: string, expires: number) {
    const { cursor: _, limit: __, ...question } = input as Page;
    return createHmac("sha256", this.secret).update(canonical([this.snapshot, op, question, id, label, expires])).digest("base64url");
  }

  issue(request: Request, { id, label }: { id: string; label: string }): string {
    const expires = now() + MINUTES;
    return [id, expires, this.sign(request, id, label, expires)].join(".");
  }

  open(request: Request, cursor: string | undefined): { id: string; fits: (label: string) => boolean } | undefined {
    if (cursor === undefined) return undefined;
    const [, id, expires, signature] = /^(.+)\.([1-9]\d{0,9})\.([A-Za-z0-9_-]{43})$/.exec(cursor) ?? [];
    if (!signature || Number(expires) <= now()) throw new Stopped("expired");
    return { id, fits: label => timingSafeEqual(Buffer.from(signature), Buffer.from(this.sign(request, id, label, Number(expires)))) };
  }
}
