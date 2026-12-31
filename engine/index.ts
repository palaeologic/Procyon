import {
  LIMITS, type Count, type Direction, type Filters, type Group, type Inputs, type Op,
  type Outputs, type Page, type Reply, type Request, type Status,
} from "../contract/explorer.ts";
import { ABOUT_TERMS, CHAIN, DOMAIN, OTHER_NAME, RANGE, SUBCLASS, SUBPROPERTY, TYPE } from "../contract/release.ts";
import { differences } from "./changes.ts";
import { digest } from "./digest.ts";
import { shortestPaths } from "./path.ts";
import { matchPattern } from "./pattern.ts";
import { membersAt, places, positionsOf, type Positions } from "./places.ts";
import { canonical, Cursors, valid } from "./request.ts";
import { Budget, Run, Stopped } from "./run.ts";
import { CATEGORIES, CLASS, ENTITY, RELATIONSHIP, type Scope } from "./scope.ts";
import { fold } from "./text.ts";
import { contentsOf, membersOf, totals, valuesOf } from "./totals.ts";

/** More than the hardest searches in bench/paths.ts need. */
const PATH_STEPS = 10_000_000;
const PATTERN_STEPS = 50_000_000;
/** Rows of large answers kept for the next page. Together they stay smaller than the index. */
const RECENT_ROWS = 500_000;
/** Terms that describe the ontology itself. They have definitions, but aren't something to ask about. */
const META: readonly string[] = [TYPE, SUBCLASS, SUBPROPERTY, DOMAIN, RANGE, CHAIN, ...ABOUT_TERMS];

/** Answers questions about one scope. It holds nothing about who is asking. */
export class Engine {
  private readonly cursors: Cursors;
  private readonly recent = new Map<string, { until: number; value: unknown; rows: number }>();
  private attributes?: ReturnType<typeof contentsOf>;
  private positions?: Positions;

  /** `history` opens the earlier versions this reader can compare with. Few people ask, so it waits until one does. */
  constructor(readonly scope: Scope, secret: string,
              private readonly history: () => { scope: Scope; compare: string[] }[] = () => []) {
    this.cursors = new Cursors(secret, scope.snapshot);
  }

  /** `late` lists graphs whose latest update failed. An unexpected error is thrown, never described in the reply. */
  answer(request: unknown, run = new Run(), late: readonly string[] = []): Reply {
    const status: Status = {
      v: 1, snapshot: this.scope.snapshot, graphs: this.scope.graphs.map((_, i) => this.scope.graph(i, late)),
      stale: false, complete: false, truncated: false, returned: 0,
    };
    status.stale = status.graphs.some(graph => graph.stale);
    try {
      run.check();
      if (!valid(request)) throw new Stopped("invalid");
      if (request.snapshot !== undefined && request.snapshot !== status.snapshot) throw new Stopped("expired");
      return { ...status, ...this.run(request, run, late) };
    } catch (error) {
      if (!(error instanceof Stopped)) throw error;
      return { ...status, reason: error.reason, truncated: ["budget", "bytes", "timeout"].includes(error.reason) };
    }
  }

  private run(request: Request, run: Run, late: readonly string[]): Partial<Reply> {
    const { scope } = this;
    switch (request.op) {
      case "catalog": return this.catalog(request, late);
      case "schema": return this.whole(this.remember("schema", () => ({ ...schema(scope, this.contents()), places: this.where().count })));
      case "search": return this.search(request, run);
      case "describe": return this.describe(request);
      case "relationshipCounts": return this.relationshipCounts(request, run);
      case "expand": return this.expand(request, run);
      case "explain": return this.whole(this.explain(request.input.id));
      case "definitions": return this.definitions(request);
      case "path": return this.path(request.input, run);
      case "pattern": return this.pattern(request, run);
      case "totals": return this.totals(request, run);
      case "places": return this.places(request, run);
      case "changes": return this.changes(request, run, late);
    }
  }

  /** Immutable data makes this safe. It is kept inside the scope, so no other access set can reach it. */
  private remember<T>(key: string, compute: () => T, count: (value: T) => number = () => 0): T {
    const now = Date.now();
    const known = this.recent.get(key);
    if (known && known.until > now) return known.value as T;
    const value = compute();
    this.recent.delete(key);
    this.recent.set(key, { until: now + 60_000, value, rows: count(value) });
    let rows = [...this.recent.values()].reduce((sum, one) => sum + one.rows, 0);
    for (const [oldest, one] of this.recent) {
      if (oldest === key || this.recent.size <= 32 && rows <= RECENT_ROWS) break;
      this.recent.delete(oldest);
      rows -= one.rows;
    }
    return value;
  }

  private whole<K extends Op>(data: Outputs[K]): Partial<Reply<K>> {
    const reply = { data, returned: 1, total: 1, complete: true };
    if (size(reply) > LIMITS.bytes) throw new Stopped("bytes");
    return reply;
  }

  /**
   * Cuts one page out of `count` rows. `weigh` keeps the evidence on a page within the page
   * limit too. A row is never split: if it doesn't fit, the page ends before it.
   */
  private page<K extends Op>(request: Request, count: number, build: (from: number, to: number) => Outputs[K],
                             weigh: (row: number) => number = () => 1): Partial<Reply<K>> {
    const { cursor, limit = LIMITS.page, ...question } = request.input as Page;
    const key = canonical([request.op, question]);
    const from = this.cursors.offset(key, { cursor });
    let to = from, weight = 0;
    while (to < count && to - from < limit) {
      weight += weigh(to);
      if (weight > LIMITS.maxPage && to > from) break;
      to++;
    }
    for (let reason: "page" | "bytes" = "page"; ; reason = "bytes") {
      const more = to < count;
      const reply: Partial<Reply<K>> = {
        data: build(from, to), returned: to - from, total: count, complete: !more, truncated: more,
        ...(more ? { reason, next: this.cursors.issue(key, to) } : {}),
      };
      if (size(reply) <= LIMITS.bytes - 64 * 1024) return reply;
      if (to - from <= 1) throw new Stopped("bytes");
      to = from + Math.floor((to - from) / 2);
    }
  }

  private find(id: string, category?: number): number {
    const item = this.scope.find(id);
    if (item === undefined || category !== undefined && this.scope.at.category[item] !== category) throw new Stopped("not-found");
    return item;
  }

  /** Turns a filter into tests on positions. A class or origin the reader can't see matches nothing. */
  private filter({ type, origin, kind }: Filters) {
    const { scope } = this;
    const classes = type === undefined ? undefined : scope.within(type);
    const graphs = scope.graphs.map(graph =>
      (origin === undefined || graph.origin === origin) && (kind === undefined || graph.kind === kind));
    return {
      item: (item: number) => !classes || scope.isIn(classes, item),
      graph: (graph: number) => graphs[graph],
    };
  }

  private catalog(request: Request<"catalog">, late: readonly string[]) {
    const { scope } = this;
    const contents = this.remember("contents", () => scope.graphs.map((_, graph) => graphContents(scope, graph)));
    const types = this.remember("types", () => {
      const records = recordsOf(scope);
      return terms(scope, CLASS).map(item => ({ item: scope.item(item), count: records(item) })).filter(({ count }) => count > 0);
    });
    return this.page<"catalog">(request, scope.graphs.length, (from, to) => ({
      entries: scope.graphs.slice(from, to).map((_, i) => ({ graph: scope.graph(from + i, late), contents: contents[from + i] })),
      types,
    }));
  }

  private search(request: Request<"search">, run: Run) {
    const { scope } = this;
    const { text, type, origin, category } = request.input;
    const { items, types } = this.remember(canonical(["search", text, type, origin, category]), () => {
      const { at } = scope;
      const wanted = fold(text.trim());
      const exact = scope.find(text.trim());
      const filter = this.filter({ type, origin });
      const only = category === undefined ? -1 : CATEGORIES.indexOf(category);
      const buckets: number[][] = [[], [], [], []];
      const counts = new Map<number, number>();
      const count = (type: number) => { counts.set(type, (counts.get(type) ?? 0) + 1); };
      for (const item of at.byRank) {
        run.tick();
        if (only >= 0 && at.category[item] !== only) continue;
        // With nothing to look for, records come first, then classes, relationships and rules.
        const place = item === exact ? 0 : wanted ? position(at.text[item], wanted) : at.category[item];
        if (place < 0 || origin !== undefined && !scope.declaredIn(item).some(filter.graph)) continue;
        // The same as `classesOf`, without making a list for each of a million records.
        if (at.type[item] >= 0) count(at.type[item]);
        at.moreTypes.get(item)?.forEach(count);
        if (filter.item(item)) buckets[place].push(item);
      }
      const byClass = [...counts].sort(([a, m], [b, n]) => n - m || at.rank[a] - at.rank[b]);
      return { items: Uint32Array.from(buckets.flat()), types: byClass.map(([i, count]): Count => ({ item: scope.item(i), count })) };
    });
    const wanted = fold(text.trim());
    return this.page<"search">(request, items.length, (from, to) => {
      const found = Array.from(items.subarray(from, to));
      return { items: found.map(item => scope.item(item)), types, also: Object.fromEntries(found.flatMap(item => otherName(scope, item, wanted))) };
    });
  }

  private describe(request: Request<"describe">) {
    const { scope } = this;
    const { at } = scope;
    const item = this.find(request.input.id);
    const type = scope.find(TYPE);
    const [start, end] = type === undefined || at.category[item] !== ENTITY ? [0, 0] : scope.along(item, "out", type);
    const notes = scope.notes(item);
    const first = at.firstValue[item];
    const rows = [end - start, notes.length, at.firstValue[item + 1] - first];
    return this.page<"describe">(request, rows[0] + rows[1] + rows[2], (from, to) => {
      // The page runs over classes, then notes, then attributes.
      const part = (index: number) => {
        const before = rows.slice(0, index).reduce((a, b) => a + b, 0);
        return [Math.max(from - before, 0), Math.min(to - before, rows[index])];
      };
      const range = <T>([low, high]: number[], build: (i: number) => T) =>
        Array.from({ length: Math.max(high - low, 0) }, (_, i) => build(low + i));
      return {
        item: scope.item(item),
        types: range(part(0), i => scope.fact(at.edges[start + i] >>> 1)),
        notes: range(part(1), i => notes[i]),
        attributes: range(part(2), i => scope.attribute(item, first + i)),
      };
    });
  }

  private relationshipCounts(request: Request<"relationshipCounts">, run: Run) {
    const { scope } = this;
    const { at } = scope;
    const item = this.find(request.input.id);
    const filter = this.filter(request.input);
    const type = at.category[item] === ENTITY ? scope.find(TYPE) : undefined;
    const groups: Group[] = [];
    let current: { key: number; kinds: Set<Group["kinds"][number]>; count: number; last: number; types: Set<number> } | undefined;
    const close = () => {
      if (!current?.count) return;
      const [direction, predicate] = [current.key & 1 ? "in" : "out", current.key >>> 1] as [Direction, number];
      const [shared] = current.types.size === 1 ? current.types : [-1];
      groups.push({
        predicate: scope.item(predicate), direction, count: current.count, kinds: [...current.kinds].sort().reverse(),
        ...(shared >= 0 ? { type: scope.item(shared) } : {}),
      });
    };
    for (let i = at.firstEdge[item]; i < at.firstEdge[item + 1]; i++) {
      run.tick();
      const edge = at.edges[i], fact = edge >>> 1;
      if (at.predicate[fact] === type) continue;
      const key = at.predicate[fact] * 2 + (edge & 1);
      if (current?.key !== key) {
        close();
        current = { key, kinds: new Set(), count: 0, last: -1, types: new Set() };
      }
      const neighbour = scope.neighbour(edge);
      if (!filter.graph(at.source[fact]) || !filter.item(neighbour)) continue;
      current.kinds.add(scope.kind(at.source[fact]));
      if (neighbour !== current.last) current.count++;
      current.last = neighbour;
      current.types.add(at.type[neighbour]);
    }
    close();
    return this.page<"relationshipCounts">(request, groups.length, (from, to) =>
      ({ item: scope.item(item), groups: groups.slice(from, to) }));
  }

  private expand(request: Request<"expand">, run: Run) {
    const { scope } = this;
    const { at } = scope;
    const { id, predicate, direction } = request.input;
    const filter = this.filter(request.input);
    const [start, end] = scope.along(this.find(id), direction, this.find(predicate, RELATIONSHIP));
    // Facts about one neighbour belong together, so each row is a neighbour with all its evidence.
    const facts: number[] = [], rows: number[] = [];
    let last = -1;
    for (let i = start; i < end; i++) {
      run.tick();
      const neighbour = scope.neighbour(at.edges[i]);
      if (!filter.graph(at.source[at.edges[i] >>> 1]) || !filter.item(neighbour)) continue;
      if (neighbour !== last) rows.push(facts.length);
      last = neighbour;
      facts.push(at.edges[i] >>> 1);
    }
    const until = (row: number) => rows[row] ?? facts.length;
    return this.page<"expand">(request, rows.length,
      (from, to) => ({ edges: facts.slice(until(from), until(to)).map(fact => scope.fact(fact)) }),
      row => until(row + 1) - until(row));
  }

  private explain(id: string): Outputs["explain"] {
    const { scope } = this;
    const { at } = scope;
    const position = scope.findFact(id);
    if (position === undefined || position < at.firstProof) throw new Stopped("not-found");
    const { mapping, reasoner = "" } = scope.graphs[at.source[position]];
    return {
      conclusion: scope.fact(position),
      proof: {
        rule: scope.item(at.rules[position - at.firstProof]), premises: Array.from(premisesOf(scope, position), place => scope.premise(place)),
        reasoner, mapping, fingerprint: fingerprint(scope, position),
      },
    };
  }

  private definitions(request: Request<"definitions">) {
    const { scope } = this;
    const { at } = scope;
    const item = this.find(request.input.id);
    if (at.category[item] === ENTITY) throw new Stopped("not-found");
    const facts: number[] = [];
    for (let i = at.firstEdge[item]; i < at.firstEdge[item + 1]; i++) {
      const fact = at.edges[i] >>> 1;
      if (scope.graphs[at.source[fact]].role === "ontology") facts.push(fact);
    }
    const first = at.firstValue[item];
    const total = facts.length + at.firstValue[item + 1] - first;
    return this.page<"definitions">(request, total, (from, to) => ({
      item: scope.item(item), notes: scope.notes(item),
      facts: Array.from({ length: to - from }, (_, i) => from + i < facts.length
        ? scope.fact(facts[from + i]) : scope.attribute(item, first + from + i - facts.length)),
    }));
  }

  private path({ from, to, hops, kind }: Inputs["path"], run: Run): Partial<Reply<"path">> {
    const { scope } = this;
    const found = shortestPaths(scope, this.find(from, ENTITY), this.find(to, ENTITY), hops, kind, new Budget(PATH_STEPS, run));
    const paths = found.slice(0, LIMITS.paths).map(path => path.map(fact => scope.fact(fact)));
    const more = found.length > paths.length;
    return {
      data: { paths }, returned: paths.length, complete: !more, truncated: more,
      ...(more ? { reason: "page" } : { total: paths.length }),
    };
  }

  private pattern(request: Request<"pattern">, run: Run) {
    const { scope } = this;
    const { type, where, within, at } = request.input;
    const of = within?.of === undefined ? undefined : this.find(within.of, RELATIONSHIP);
    const matches = this.remember(canonical(["pattern", type, where, within?.by, within?.key, at]), () => {
      const budget = new Budget(PATTERN_STEPS, run), found = matchPattern(scope, type, where, budget);
      const members = within ? membersOf(scope, within, found, budget) : found;
      return at ? membersAt(scope, this.where(), at, members, budget) : [...members];
    }, ({ length }) => length);
    return this.page<"pattern">(request, matches.length, (from, to) => ({
      matches: matches.slice(from, to).map(({ item, counts }) => ({ item: scope.item(item), counts, ...(of === undefined ? {} : { values: valuesOf(scope, item, of) }) })),
    }));
  }

  private totals(request: Request<"totals">, run: Run) {
    const { limit: _, cursor: __, ...question } = request.input;
    const { count, page } = this.remember(canonical(["totals", question]), () => totals(this.scope, question, this.contents(), new Budget(PATTERN_STEPS, run)), ({ count }) => count);
    return this.page<"totals">(request, count, page);
  }

  private places(request: Request<"places">, run: Run) {
    const { limit: _, cursor: __, ...question } = request.input;
    const { count, page } = this.remember(canonical(["places", question]), () => {
      const budget = new Budget(PATTERN_STEPS, run), named = "ids" in question;
      const records = named ? new Set(question.ids.map(id => this.find(id, ENTITY))) : Array.from(matchPattern(this.scope, question.type, question.where, budget), ({ item }) => item);
      return places(this.scope, this.where(), records, named, budget);
    }, ({ count }) => count);
    return this.page<"places">(request, count, page);
  }

  private where() {
    return this.positions ??= positionsOf(this.scope);
  }

  private contents() {
    return this.attributes ??= contentsOf(this.scope);
  }

  private changes(request: Request<"changes">, run: Run, late: readonly string[]) {
    const { scope } = this;
    const { id } = request.input;
    if (id !== undefined) this.find(id);
    const earlier = this.history();
    const found = this.remember(canonical(["changes", id]), () =>
      earlier.flatMap(({ scope: previous, compare }) => differences(scope, previous, compare, id, run)));
    const before = earlier.flatMap(({ scope: previous, compare }) => compare.map(graph =>
      previous.graph(previous.graphs.findIndex(({ id }) => id === graph), late)));
    return this.page<"changes">(request, found.length, (from, to) =>
      ({ before, changes: found.slice(from, to).map(({ change, fact }) => ({ change, fact: fact() })) }));
  }
}

const premisesOf = ({ at }: Scope, conclusion: number) =>
  at.premises.subarray(at.firstPremise[conclusion - at.firstProof], at.firstPremise[conclusion - at.firstProof + 1]);

/** SHA-256 of the explanation as text. It covers the fingerprints of the conclusions it rests on. docs/release.md shows the form. */
function fingerprint(scope: Scope, conclusion: number, known = new Map<number, string>()): string {
  const { at, graphs } = scope;
  const found = known.get(conclusion);
  if (found) return found;
  const { mapping, reasoner } = graphs[at.source[conclusion]];
  const terms = (place: number) => [at.subject, at.predicate, at.object].map(column => at.ids[column[place]]).join(" ");
  const premise = (place: number) => {
    const { graph, id, object } = scope.premise(place);
    const [, subject, predicate] = id.split("/");
    const said = "value" in object ? `${subject} ${predicate} ${JSON.stringify([object.value, object.datatype ?? "", object.language ?? ""])}` : terms(place);
    const own = place >= at.firstProof ? " " + fingerprint(scope, place, known) : "";
    return `premise ${graph}@${graphs.find(({ id }) => id === graph)!.version} ${said}${own}`;
  };
  const result = digest([
    "procyon-proof 1", `reasoner ${reasoner}`, `mapping ${mapping}`, `rule ${at.ids[at.rules[conclusion - at.firstProof]]}`,
    `conclusion ${terms(conclusion)}`, ...Array.from(premisesOf(scope, conclusion), premise),
  ].join("\n"));
  known.set(conclusion, result);
  return result;
}

/** 0 for the whole name, 1 for its start, 2 for the start of a word, 3 for anywhere, -1 for no match. */
export function position(text: string, wanted: string): number {
  const found = text.indexOf(wanted);
  if (found < 0) return -1;
  if (found === 0) return text.length === wanted.length || text[wanted.length] === "\n" ? 0 : 1;
  return text.includes(" " + wanted) || text.includes("\n" + wanted) ? 2 : 3;
}

/** The other name that a search found an item by, if its own name and code don't say why it is there. */
function otherName(scope: Scope, item: number, wanted: string): [id: string, name: string][] {
  const { at } = scope;
  if (!wanted || fold(`${at.labels[item]}\n${at.codes.get(item) ?? ""}`).includes(wanted)) return [];
  const predicate = scope.find(OTHER_NAME);
  for (let i = at.firstValue[item]; i < at.firstValue[item + 1]; i++) {
    if (at.valuePredicate[i] === predicate && fold(at.values[i]).includes(wanted)) return [[at.ids[item], at.values[i]]];
  }
  return [];
}

function size(value: unknown) {
  return Buffer.byteLength(JSON.stringify(value));
}

/** Records by class for a record graph, and calculated statements by relationship for its conclusions. */
function graphContents(scope: Scope, graph: number): Outputs["catalog"]["entries"][number]["contents"] {
  const { at } = scope, { role } = scope.graphs[graph];
  const counts = new Map<number, number>();
  const add = (item: number) => { counts.set(item, (counts.get(item) ?? 0) + 1); };
  if (role === "conclusions") at.source.forEach((source, fact) => { if (source === graph) add(at.predicate[fact]); });
  if (role !== "records") return [...counts].sort(([a, m], [b, n]) => n - m || at.rank[a] - at.rank[b]).map(([item, count]) => ({ item: scope.item(item), count }));
  at.ids.forEach((_, item) => {
    if (at.category[item] === ENTITY && scope.declaredIn(item).includes(graph)) scope.classesOf(item).forEach(add);
  });
  const records = recordsOf(scope, graph), all = new Map(terms(scope, CLASS).map(item => [item, records(item)]));
  // A class without records of its own says something only when no narrower one has all of them.
  const same = new Set([...all].flatMap(([item, count]) => scope.broaderThan(item).filter(broader => all.get(broader) === count)));
  return [...all].filter(([item, count]) => count > 0 && (counts.has(item) || !same.has(item))).sort(([a, m], [b, n]) => n - m || at.rank[a] - at.rank[b])
    .map(([item, all]) => { const count = counts.get(item) ?? 0; return { item: scope.item(item), count, ...(all > count ? { all } : {}) }; });
}

/** Definitions of one kind, in label order. */
const terms = ({ at }: Scope, category: number) => Array.from(at.byRank).filter(item => at.category[item] === category);

/** Counts the records of a class, those of its narrower classes included: all of them, or those of one graph. */
function recordsOf(scope: Scope, graph?: number): (item: number) => number {
  const { at } = scope;
  const isHere = (item: number) => graph === undefined || scope.declaredIn(item).includes(graph);
  const direct = new Map<number, number>();
  at.type.forEach((type, item) => { if (type >= 0 && !at.moreTypes.has(item) && isHere(item)) direct.set(type, (direct.get(type) ?? 0) + 1); });
  const groups = [...direct].map(([type, count]) => ({ types: [type], count }));
  // Records with several classes count once for each combination that they have in common.
  const mixed = new Map<string, (typeof groups)[number]>();
  for (const item of at.moreTypes.keys()) {
    if (!isHere(item)) continue;
    const types = scope.classesOf(item), key = types.join();
    const known = mixed.get(key);
    if (known) known.count++;
    else mixed.set(key, { types, count: 1 });
  }
  groups.push(...mixed.values());
  return item => {
    const marks = scope.within(at.ids[item]);
    return groups.reduce((sum, { types, count }) => sum + (types.some(type => marks[type]) ? count : 0), 0);
  };
}

function schema(scope: Scope, contents: ReturnType<typeof contentsOf>): Omit<Outputs["schema"], "places"> {
  const { at } = scope;
  const links = new Map<number, number>();
  for (const predicate of at.predicate) links.set(predicate, (links.get(predicate) ?? 0) + 1);
  const valued = new Set(at.valuePredicate);
  const related = (item: number, predicate: string) => {
    const relationship = scope.find(predicate);
    if (relationship === undefined) return [];
    const [start, end] = scope.along(item, "out", relationship);
    return Array.from(at.edges.subarray(start, end), edge => at.ids[scope.neighbour(edge)]);
  };
  // A range that is a datatype, such as a date, is written as a value because it isn't a class.
  const range = scope.find(RANGE);
  const leadsToValue = (item: number) =>
    at.valuePredicate.subarray(at.firstValue[item], at.firstValue[item + 1]).some(predicate => predicate === range);
  const records = recordsOf(scope);
  const [classes, relationships] = [CLASS, RELATIONSHIP].map(category => terms(scope, category));
  if (classes.length + relationships.length > 2000) throw new Stopped("budget");
  return {
    classes: classes.filter(item => !META.includes(at.ids[item])).map(item => ({ item: scope.item(item), broader: related(item, SUBCLASS), records: records(item) })),
    relationships: relationships.filter(item => !META.includes(at.ids[item])).map(item => ({
      item: scope.item(item), broader: related(item, SUBPROPERTY), from: related(item, DOMAIN), to: related(item, RANGE),
      links: links.get(item) ?? 0, literal: !links.has(item) && (valued.has(item) || leadsToValue(item)),
      ...(contents.has(item) ? { holds: contents.get(item) } : {}),
    })),
  };
}
