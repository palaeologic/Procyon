/** Writes a synthetic release to disk in the real format, so benchmarks go through the real server. */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Active, Manifest } from "../contract/release.ts";
import { digest } from "../engine/digest.ts";
import type { Released } from "../engine/load.ts";

export function writeRelease(root: string, released: Released[]) {
  for (const folder of ["graphs", "manifests"]) mkdirSync(join(root, folder), { recursive: true });
  const names = new Map<string, string>();
  const graphs = released.map(({ entry, file }) => {
    const text = JSON.stringify(file), sha256 = digest(text);
    names.set(entry.sha256, sha256);
    writeFileSync(join(root, "graphs", sha256 + ".json"), text);
    return { ...entry, sha256, rdf: "0".repeat(64), requires: entry.requires.map(({ id, sha256 }) => ({ id, sha256: names.get(sha256)! })) };
  });
  const manifest: Manifest = { v: 1, release: "bench", validation: "passed", shapes: "0".repeat(64), namespaces: {}, graphs };
  const text = JSON.stringify(manifest);
  writeFileSync(join(root, "manifests", digest(text) + ".json"), text);
  const active: Active = { v: 1, current: digest(text), previous: [], late: [], quarantined: [] };
  writeFileSync(join(root, "active.json"), JSON.stringify(active));
}
