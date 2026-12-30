import type { GraphEntry, Manifest } from "../contract/release.ts";

/**
 * The graphs one person may read: released, granted, not quarantined, and with
 * everything they rest on readable too. Anything unclear is left out, because a
 * grant for a conclusion alone must never reveal that its evidence exists.
 */
export function readable(manifest: Manifest, granted: readonly string[], quarantined: readonly string[] = []) {
  const entries = new Map<string, GraphEntry>();
  for (const entry of manifest.graphs) {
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
