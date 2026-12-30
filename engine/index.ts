import type { Fact, Filters, Group, Inputs, Item, Op, Reply } from "../contract.ts";
import { groupKey, type Scope } from "./scope.ts";
import { Incomplete, pager, status, valid } from "./request.ts";
export { prepare, type Scope } from "./scope.ts";

function present<T>(value: T | undefined): T {
  if (value === undefined) throw new Incomplete("not-found");
  return value;
}

function check(signal?: AbortSignal) {
  if (signal?.aborted) throw new Incomplete(signal.reason?.name === "TimeoutError" ? "timeout" : "cancelled");
}

function lookup(scope: Scope, id: string, category?: Item["category"]) {
  const item = present(scope.items.get(id));
  return present(!category || item.category === category ? item : undefined);
}

function search(scope: Scope, input: Inputs["search"], signal?: AbortSignal): Item[] {
  const query = input.text.trim().toLowerCase();
  const matches = new Set<string>();
  const buckets: Item[][] = [[], [], []];
  for (const { item, label, key } of scope.search) {
    check(signal);
    if (input.category && item.category !== input.category ||
        input.type && item.type !== input.type ||
        input.origin && scope.origins.get(item.graph) !== input.origin ||
        matches.has(item.id) || !key.includes(query) && !label.includes(query)) continue;
    const rank = label === query || key === query ? 0 : label.startsWith(query) || key.startsWith(query) ? 1 : 2;
    buckets[rank].push(item);
    matches.add(item.id);
  }
  return buckets.flat();
}

// Group by neighbour before paging. Parallel evidence is kept together on exactly one page.
function neighbours(scope: Scope, links: Map<string, Fact[]>, input: Filters, signal?: AbortSignal) {
  const results: Fact[][] = [];
  for (const [id, evidence] of links) {
    check(signal);
    if (input.type && scope.items.get(id)?.type !== input.type) continue;
    const visible = input.origin ? evidence.filter(f => scope.origins.get(f.graph) === input.origin) : evidence;
    if (visible.length) results.push(visible);
  }
  return results;
}

function count(scope: Scope, links: Map<string, Fact[]>, filters: Filters, signal?: AbortSignal) {
  return filters.type || filters.origin ? neighbours(scope, links, filters, signal).length : links.size;
}

/** Undirected, shortest within the requested depth. Return evidence in its recorded direction. */
function shortest(scope: Scope, { from, to, depth }: Inputs["path"], signal?: AbortSignal) {
  lookup(scope, from);
  lookup(scope, to);
  if (from === to) return [];
  let queue: { id: string; path: Fact[] }[] = [{ id: from, path: [] }];
  const seen = new Set([from]);
  let budget = 20_000;
  for (let hop = 0; hop < depth && queue.length > 0; hop++) {
    const next: typeof queue = [];
    for (const current of queue) {
      for (const group of scope.links.get(current.id)?.values() ?? []) {
        for (const [id, evidence] of group.neighbours) {
          check(signal);
          if (--budget < 0) throw new Incomplete("budget");
          if (seen.has(id)) continue;
          seen.add(id);
          const path = [...current.path, evidence[0]];
          if (id === to) return path;
          next.push({ id, path });
        }
      }
    }
    queue = next;
  }
  return [];
}

export function execute(scope: Scope, request: unknown, signal?: AbortSignal): Reply<Op> {
  try {
    check(signal);
    if (!valid(request)) throw new Incomplete("invalid");
    if (request.snapshot && request.snapshot !== scope.snapshot) throw new Incomplete("expired");
    const page = pager(scope, request);
    const { op, input } = request;
    switch (op) {
      case "catalog": {
        const types = scope.search.filter(entry => entry.item.category === "class").map(e => e.item);
        if (types.length > 500) throw new Incomplete("budget");
        return page(scope.graphs, entries => ({ entries, types }));
      }
      case "search":
        return page(search(scope, input, signal), items => ({ items }));
      case "describe": {
        const item = lookup(scope, input.id);
        return page(scope.attributes.get(item.id) ?? [], facts => ({
          item, attributes: facts.filter(f => !scope.review.has(f.id)),
          review: facts.filter(f => scope.review.has(f.id)),
        }));
      }
      case "definitions": {
        const item = lookup(scope, input.id);
        if (item.category === "entity") throw new Incomplete("not-found");
        return page(scope.definitions.get(item.id) ?? [], facts => ({ item, facts }));
      }
      case "relationshipCounts": {
        const groups: Group[] = [];
        for (const { predicate, direction, neighbours } of scope.links.get(lookup(scope, input.id).id)?.values() ?? []) {
          const n = count(scope, neighbours, input, signal);
          if (n > 0) groups.push({ predicate, direction, count: n });
        }
        return page(groups, groups => ({ groups }));
      }
      case "expand": {
        const item = lookup(scope, input.id);
        lookup(scope, input.predicate, "relationship");
        const group = scope.links.get(item.id)?.get(groupKey(input.direction, input.predicate));
        const rows = group ? neighbours(scope, group.neighbours, input, signal) : [];
        return page(rows, groups => ({ edges: groups.flat() }), rows => rows.length);
      }
      case "explain": {
        const proof = present(scope.proofs.get(input.id));
        return page([proof], () => proof);
      }
      case "path": {
        const edges = shortest(scope, input, signal);
        return page(edges, edges => ({ edges }));
      }
      case "pattern": {
        lookup(scope, input.type, "class");
        lookup(scope, input.predicate, "relationship");
        if (input.targetType) lookup(scope, input.targetType, "class");
        const matches: { item: Item; count: number }[] = [];
        const key = groupKey(input.direction, input.predicate);
        for (const item of scope.items.values()) {
          check(signal);
          if (item.category !== "entity" || item.type !== input.type) continue;
          const group = scope.links.get(item.id)?.get(key);
          if (!group || group.neighbours.size < input.min) continue;
          const n = count(scope, group.neighbours, { type: input.targetType }, signal);
          if (n >= input.min) matches.push({ item, count: n });
        }
        return page(matches, matches => ({ matches }));
      }
    }
  } catch (error) {
    const reason = error instanceof Incomplete ? error.reason : "unavailable";
    return { ...status(scope), reason, truncated: ["budget", "bytes", "timeout", "cancelled"].includes(reason) };
  }
}
