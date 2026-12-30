import type { GraphEntry } from "../contract/release.ts";

/**
 * The graphs one person may read: released, granted, not quarantined, and with
 * everything they rest on readable too. Anything unclear is left out, because a
 * grant for a conclusion alone must never reveal that its evidence exists.
 */
export function readable({ graphs }: { graphs: GraphEntry[] }, granted: readonly string[], quarantined: readonly string[] = []) {
  const entries = new Map<string, GraphEntry>();
  for (const entry of graphs) {
    if (entry.state === "released" && granted.includes(entry.id) && !quarantined.includes(entry.id)) {
      entries.set(entry.id, entry);
    }
  }
  const allowed = new Map<string, GraphEntry>();
  // Ontologies first, then records, then conclusions: each may only rest on the ones before it.
  for (const role of ["ontology", "records", "conclusions"] as const) {
    for (const entry of entries.values()) {
      if (entry.role !== role) continue;
      const needs = entry.requires.map(({ id, sha256 }) => {
        const found = allowed.get(id);
        return found?.sha256 === sha256 ? found : undefined;
      });
      if (needs.every(found => found !== undefined) && rests(entry, needs)) allowed.set(entry.id, entry);
    }
  }
  return [...allowed.values()].sort((a, b) => a.id < b.id ? -1 : 1);
}

function rests(entry: GraphEntry, needs: GraphEntry[]) {
  const ontologies = needs.filter(need => need.role === "ontology").length;
  const records = needs.filter(need => need.role === "records");
  if (entry.role === "ontology") return entry.kind === "Original" && needs.length === 0;
  if (entry.role === "records") return entry.kind === "Original" && ontologies > 0 && records.length === 0;
  return entry.kind === "Calculated" && ontologies > 0 && records.length === 1 &&
    records[0].audience === entry.audience && needs.length === ontologies + 1;
}

/** Earlier versions that belong together, and which of them to compare with today's. */
export interface Earlier { graphs: GraphEntry[]; compare: string[] }

/**
 * What each readable graph replaced. Conclusions are compared as they stood with the records
 * and definitions they were calculated from, so an explanation of an old one still holds.
 */
export function earlier(entries: GraphEntry[]): Earlier[] {
  const versions = (id: string) => entries.filter(entry => entry.id === id).flatMap(entry => [entry, entry.before ?? []]).flat();
  const evidence = (entry: Omit<GraphEntry, "before">) => {
    const found = entry.requires.map(({ id, sha256 }) => versions(id).find(version => version.sha256 === sha256));
    return found.every(version => version !== undefined) ? found : undefined;
  };
  const group = (compare: string[], ...graphs: GraphEntry[]): Earlier => ({
    compare, graphs: graphs.map(({ before: _, ...entry }) => entry),
  });
  return entries.flatMap(entry => {
    if (entry.role === "ontology") return entry.before ? [group([entry.id], entry.before)] : [];
    if (entry.role !== "records") return [];
    const conclusions = entries.find(other => other.role === "conclusions" && other.requires.some(({ id }) => id === entry.id));
    // Without their exact evidence, old conclusions are left out and the records compared alone.
    for (const last of [conclusions?.before, entry.before]) {
      const needs = last && evidence(last);
      if (needs) return [group(last.id === entry.id ? [entry.id] : [entry.id, last.id], ...needs, last)];
    }
    return [];
  });
}
