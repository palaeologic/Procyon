import { createHash, randomBytes } from "node:crypto";
import type { Direction, Fact, Graph, Item, Proof } from "../contract.ts";
import type { Bundle, Partition, RecordFact } from "../snapshot.ts";

export function identifier(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value);
}
function text(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 2048;
}
function requireValid(value: unknown): asserts value {
  if (!value) throw new Error("Unusable release");
}

/** Publisher's canonical form uses sorted ASCII field names, compact UTF-8 JSON. */
export function canonical(value: unknown): string {
  return JSON.stringify(value, (_, member) =>
    member && typeof member === "object" && !Array.isArray(member)
      ? Object.fromEntries(Object.keys(member).sort().map(key => [key, member[key]]))
      : member,
  );
}
export function digest(value: unknown): string {
  return createHash("sha256").update(canonical(value)).digest("hex");
}

type Link = { predicate: Item; direction: Direction; neighbours: Map<string, Fact[]> };
type Entry = { item: Item; label: string; key: string };
export interface Scope {
  snapshot: string;
  graphs: Graph[];
  origins: Map<string, string>;
  requires: Map<string, readonly string[]>;
  items: Map<string, Item>;
  search: Entry[];
  links: Map<string, Map<string, Link>>;
  definitions: Map<string, Fact[]>;
  attributes: Map<string, Fact[]>;
  review: Set<string>;
  proofs: Map<string, { conclusion: Fact; proof: Proof }>;
  cursorSecret: string;
}

const processSecret = randomBytes(32).toString("base64url");
const order = (a: string, b: string) => a === b ? 0 : a < b ? -1 : 1;
export const groupKey = (direction: Direction, predicate: string) => direction + ":" + predicate;

function eligible(bundle: Bundle, grants: readonly string[]): Partition[] {
  requireValid(bundle.v === 1 && bundle.validation === "passed" &&
    [bundle.release, bundle.ontology, bundle.mapping, bundle.reasoner].every(text));
  const allowed = new Set(grants);
  const selected = bundle.graphs.filter(g => allowed.has(g.id));
  requireValid(new Set(selected.map(g => g.id)).size === selected.length);
  const partitions = selected.filter(g => g.state === "released" && text(g.audience) &&
    Array.isArray(g.requires) && g.requires.every(identifier));
  // Only dependencies that were themselves granted count. Cycles never enter the closure.
  const readable = new Map<string, Partition>();
  for (;;) {
    const size = readable.size;
    for (const g of partitions) {
      if (readable.has(g.id) || !g.requires.every(id => readable.has(id))) continue;
      const deps = g.requires.map(id => readable.get(id)!);
      const hasOntology = deps.some(d => d.role === "ontology");
      const records = deps.filter(d => d.role === "records");
      if (g.role === "ontology" && deps.length === 0 ||
          g.role === "records" && hasOntology && deps.every(d => d.role === "ontology") ||
          g.role === "conclusions" && hasOntology && records.length > 0 &&
          records.every(d => d.audience === g.audience) && deps.every(d => d.role !== "conclusions")) {
        readable.set(g.id, g);
      }
    }
    if (size === readable.size) break;
  }
  return [...readable.values()].sort((a, b) => order(a.id, b.id));
}

function metadata(g: Partition): Graph {
  const { id, origin, role, kind, version, releasedAt, sourceAt, staleAt, count } = g;
  requireValid(identifier(id) && text(origin) && text(version) &&
    [releasedAt, sourceAt, staleAt].every(t => text(t) && Number.isFinite(Date.parse(t))) &&
    kind === (role === "conclusions" ? "Calculated" : "Original") &&
    count === g.facts.length && digest({ items: g.items, facts: g.facts }) === g.checksum);
  // Never send a partition, even a spread copy, as catalog metadata.
  return { id, origin, role, kind, version, releasedAt, sourceAt, staleAt, count };
}

function add<K, T>(map: Map<K, T[]>, key: K, value: T) {
  const existing = map.get(key);
  if (existing) existing.push(value);
  else map.set(key, [value]);
}

function link(scope: Scope, id: string, direction: Direction, other: string, fact: Fact) {
  const groups = scope.links.get(id) ?? new Map<string, Link>();
  const key = groupKey(direction, fact.predicate.id);
  const group = groups.get(key) ?? { predicate: fact.predicate, direction, neighbours: new Map<string, Fact[]>() };
  add(group.neighbours, other, fact);
  groups.set(key, group);
  scope.links.set(id, groups);
}

function checkFact(g: Partition, f: RecordFact) {
  requireValid([f.s, f.p].every(identifier) &&
    (f.o === undefined ? text(f.value) : identifier(f.o) && f.value === undefined) &&
    (f.review === undefined || typeof f.review === "boolean") &&
    (!f.review || g.role === "records" && f.value !== undefined) &&
    (g.kind === "Calculated" ? !!f.proof : f.proof === undefined) &&
    f.id === digest([g.id, g.version, f.s, f.p, f.o ?? null, f.value ?? null, f.review ?? false]));
}

export function prepare(bundle: Bundle, grants: readonly string[], prohibited: readonly string[],
                        cursorSecret = processSecret): Scope {
  const partitions = eligible(bundle, grants);
  const graphs = partitions.map(metadata);
  const forbidden = new Set(prohibited);
  const scope: Scope = {
    graphs, cursorSecret,
    snapshot: digest(partitions.map((g, i) => [graphs[i], g.checksum])),
    origins: new Map(graphs.map(g => [g.id, g.origin])),
    requires: new Map(partitions.map(g => [g.id, [...g.requires]])),
    items: new Map(), search: [], links: new Map(), definitions: new Map(),
    attributes: new Map(), review: new Set(), proofs: new Map(),
  };
  const declared = new Map<string, Map<string, Item>>();
  for (const g of partitions) {
    const local = new Map<string, Item>();
    declared.set(g.id, local);
    for (const { id, label, type, typeLabel, category, description } of g.items) {
      requireValid(identifier(id) && identifier(type) && text(typeLabel) && text(label) &&
        (description === undefined || text(description)) && !local.has(id) &&
        (g.role === "ontology" ? ["class", "relationship", "rule"].includes(category)
          : g.role === "records" && category === "entity") &&
        !(category === "relationship" && forbidden.has(id)));
      const item = { id, label, type, typeLabel, category, description, graph: g.id, kind: g.kind };
      const prior = scope.items.get(id);
      // A shared identifier means identical identity, never an approximate match.
      requireValid(!prior || prior.category === category && prior.type === type && prior.label === label);
      local.set(id, item);
      if (!prior) scope.items.set(id, item);
      scope.search.push({ item, label: label.toLowerCase(), key: id.toLowerCase() });
    }
  }
  scope.search.sort((a, b) => order(a.label, b.label) || order(a.item.id, b.item.id));

  const originals = new Map<string, Fact>();
  for (const g of [...partitions].sort((a, b) => order(b.kind, a.kind))) {
    // Resolve only within this graph and its declared dependencies. A grant to a
    // different graph must never repair missing evidence.
    const sources = [g.id, ...g.requires].map(id => declared.get(id)!);
    function resolve(id: string): Item {
      for (const source of sources) {
        const item = source.get(id);
        if (item) return item;
      }
      throw new Error("Unusable release");
    }
    for (const item of g.items) {
      if (item.category === "entity") requireValid(resolve(item.type).category === "class");
    }
    for (const f of g.facts) {
      checkFact(g, f);
      const subject = resolve(f.s);
      const predicate = resolve(f.p);
      const object = f.o === undefined ? f.value! : resolve(f.o);
      requireValid(!forbidden.has(f.p) && predicate.category === "relationship" &&
        !originals.has(f.id) && !scope.proofs.has(f.id));
      const fact = { id: f.id, graph: g.id, kind: g.kind, subject, predicate, object };
      if (f.proof) {
        const { rule, fingerprint, premises } = f.proof;
        const ruleItem = resolve(rule);
        requireValid(ruleItem.category === "rule" && premises.length >= 2 &&
          fingerprint === digest(["v1", bundle.release, bundle.mapping, bundle.reasoner,
            bundle.ontology, g.id, g.version, f.id, rule, premises]));
        const evidence = premises.map(id => {
          const source = originals.get(id);
          requireValid(source && g.requires.includes(source.graph) && !scope.review.has(id));
          return source;
        });
        requireValid(evidence.some(row => row.graph === ruleItem.graph) &&
          evidence.some(row => row.subject.category === "entity"));
        const { release, ontology, mapping, reasoner } = bundle;
        scope.proofs.set(f.id, {
          conclusion: fact,
          proof: { rule: ruleItem, fingerprint, premises: evidence, release, ontology, mapping, reasoner },
        });
      } else originals.set(f.id, fact);
      if (g.role === "ontology") {
        for (const id of new Set([f.s, f.p, f.o])) if (id) add(scope.definitions, id, fact);
      } else if (typeof object === "string") {
        add(scope.attributes, subject.id, fact);
        if (f.review) scope.review.add(f.id);
      } else {
        link(scope, subject.id, "out", object.id, fact);
        link(scope, object.id, "in", subject.id, fact);
      }
    }
  }
  return scope;
}
