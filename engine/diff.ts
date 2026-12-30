import type { Fact } from "../contract.ts";
import type { Scope } from "./scope.ts";

type Change = { change: "Added" | "Removed"; fact: Fact };
type Comparison = { before: string; after: string; changes: Change[]; truncated: boolean };

function inspect(scope: Scope, allowed: Set<string>, id: string) {
  const versions = scope.graphs.filter(g => allowed.has(g.id))
    .map(g => g.origin + " v" + g.version).join(" · ");
  const rows = new Map<string, Fact>();
  function capture(fact: Fact) {
    if (!allowed.has(fact.graph)) return;
    const value = typeof fact.object === "string" ? ["literal", fact.object] : ["item", fact.object.id];
    // An assertion's identity includes its source but omits version-specific evidence IDs.
    const key = [fact.graph, fact.kind, fact.subject.id, fact.predicate.id, value, scope.review.has(fact.id)];
    rows.set(JSON.stringify(key), fact);
  }
  for (const fact of scope.attributes.get(id) ?? []) capture(fact);
  for (const group of scope.links.get(id)?.values() ?? []) {
    for (const evidence of group.neighbours.values()) for (const fact of evidence) capture(fact);
  }
  return { versions, rows };
}

/** The caller rechecks grants on both handles. A graph newly granted or withdrawn
 * cannot masquerade as an addition or deletion, even through proof dependencies. */
export function compare(current: Scope, previous: Scope, id: string): Comparison | undefined {
  const allowed = new Set(current.graphs.filter(g => previous.origins.has(g.id)).map(g => g.id));
  const sources = [current, previous];
  for (;;) {
    const size = allowed.size;
    for (const scope of sources) {
      for (const key of allowed) {
        if (scope.requires.get(key)!.some(d => !allowed.has(d))) allowed.delete(key);
      }
    }
    if (size === allowed.size) break;
  }
  if (!sources.every(scope => scope.search.some(({ item }) =>
    item.category === "entity" && item.id === id && allowed.has(item.graph)))) return undefined;

  const before = inspect(previous, allowed, id);
  const after = inspect(current, allowed, id);
  const changes: Change[] = [];
  const result = { before: before.versions, after: after.versions, changes };
  for (const [source, other, change] of [[after, before, "Added"], [before, after, "Removed"]] as const) {
    for (const [key, fact] of source.rows) {
      if (other.rows.has(key)) continue;
      if (changes.length === 100) return { ...result, truncated: true };
      changes.push({ change, fact });
    }
  }
  return { ...result, truncated: false };
}
