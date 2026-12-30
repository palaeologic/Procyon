import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { identifier, integer, list, map, oneOf, optional, pattern, sha256, shape, text, time, type Check } from "../contract/check.ts";
import type { Active, GraphEntry, Manifest, Policy } from "../contract/release.ts";
import { digest } from "../engine/digest.ts";
import type { Report } from "./log.ts";

/** What is live right now. A host with its own release store implements this instead. */
export interface ReleaseSource {
  /** Asked before every answer, so it has to be cheap. Rejects only when nothing was ever usable. */
  live(): Promise<Live>;
  /** Path of a graph file, by its digest. The worker that opens it checks the digest again. */
  file(sha256: string): string;
  /** Path of a graph's RDF, by the digest of that file. Only people who may use SPARQL need it. */
  rdf(sha256: string): string;
}
export interface Live {
  graphs: GraphEntry[];
  late: string[];
  quarantined: string[];
  /** As in the manifest. They serve every graph, so readers must never see them. */
  namespaces: Record<string, string>;
}

/** What the operator accepts, besides a release being intact. */
export interface Trust {
  /** File listing the manifest digests that may go live, one per line. `#` starts a comment. */
  pins?: string;
  /** The only graph files that may be served, and their RDF. The demo uses it to stay synthetic. */
  graphs?: readonly string[];
}

const version = pattern(/^[A-Za-z0-9._+-]{1,64}$/);
const count = integer(0, 2 ** 31);
const entry = (before: Check): Check => shape({
  id: identifier, iri: text(1, 2048), origin: text(1, 256), role: oneOf("ontology", "records", "conclusions"),
  kind: oneOf("Original", "Calculated"), audience: text(1, 256), state: oneOf("released", "quarantined", "staged"),
  version, mapping: version, reasoner: optional(version), requires: list(shape({ id: identifier, sha256 }), 64),
  sourceAt: time, releasedAt: time, staleAt: time,
  counts: shape({ items: count, facts: count, values: count, notes: count }), sha256, rdf: sha256, before,
});
const isManifest = shape({
  v: value => value === 1, release: text(1, 256), validation: value => value === "passed", shapes: sha256,
  namespaces: map(text(1, 2048), text(0, 64)), graphs: list(entry(optional(entry(value => value === undefined))), 10_000),
});
const isActive = shape({
  v: value => value === 1, current: sha256, previous: list(sha256, 2), late: list(identifier), quarantined: list(identifier),
});
const isPolicy = shape({
  v: value => value === 1, prohibited: shape({ predicates: list(text(1, 2048)), patterns: list(text(1, 1024)) }),
});

function parse<T>(data: Buffer | string, check: Check, what: string): T {
  let value: unknown;
  try { value = JSON.parse(data.toString()); } catch { /* Reported below, without quoting the file. */ }
  if (!check(value)) throw new Unusable(`${what} is not valid`);
  return value as T;
}
/** Safe to log: it names a file or a check, never its content. */
export class Unusable extends Error {}

export async function readPolicy(path: string): Promise<Policy> {
  const policy = parse<Policy>(await readFile(path), isPolicy, "The policy file");
  for (const expression of policy.prohibited.patterns) {
    try { new RegExp(expression, "u"); } catch { throw new Unusable("The policy file has an unusable pattern"); }
  }
  return policy;
}

/**
 * Follows a release directory. A new version goes live here once its manifest is complete,
 * intact and trusted. Until then, and if it never is, the last good one stays.
 */
export class ReleaseDirectory implements ReleaseSource {
  private known?: { mark: string; live: Live };
  private refused?: { mark: string; until: number };
  private refreshing?: Promise<void>;

  constructor(private readonly root: string, private readonly report: Report, private readonly trust: Trust = {}) {}

  file(digest: string) {
    return join(this.root, "graphs", digest + ".json");
  }

  rdf(digest: string) {
    return join(this.root, "rdf", digest + ".nq");
  }

  async live(): Promise<Live> {
    let mark = "missing";
    try { mark = await this.mark(); } catch { /* Handled as a release that can't be read. */ }
    const waiting = this.refused?.mark === mark && this.refused.until > Date.now();
    if (this.known?.mark !== mark && !waiting) {
      this.refreshing ??= this.refresh(mark).finally(() => { this.refreshing = undefined; });
      await this.refreshing;
    }
    if (!this.known) throw new Unusable("No usable release");
    return this.known.live;
  }

  /** Changes whenever the operator activates something, or changes what is trusted. */
  private async mark() {
    const files = [join(this.root, "active.json"), ...(this.trust.pins ? [this.trust.pins] : [])];
    const stats = await Promise.all(files.map(file => stat(file, { bigint: true })));
    return stats.map(({ ino, size, mtimeNs }) => [ino, size, mtimeNs].join("-")).join(" ");
  }

  private async refresh(mark: string) {
    let active: Active | undefined;
    try {
      active = parse<Active>(await readFile(join(this.root, "active.json")), isActive, "active.json");
      const manifest = await this.manifest(active.current);
      const changed = this.known !== undefined;
      this.known = { mark, live: { graphs: manifest.graphs, late: active.late, quarantined: active.quarantined, namespaces: manifest.namespaces } };
      this.refused = undefined;
      if (changed) this.report("release-changed");
    } catch (error) {
      // Withdrawing a graph works even when the version that came with it doesn't.
      if (active && this.known) this.known.live = { ...this.known.live, late: active.late, quarantined: active.quarantined };
      if (this.refused?.mark !== mark) {
        this.report("release-refused", error instanceof Unusable ? error.message : "A release file can't be read");
      }
      this.refused = { mark, until: Date.now() + 5000 };
    }
  }

  private async manifest(name: string): Promise<Manifest> {
    if (this.trust.pins) {
      const lines = (await readFile(this.trust.pins, "utf8")).split("\n").map(line => line.replace(/#.*/, "").trim());
      const pins = lines.filter(line => line !== "");
      if (!pins.every(sha256)) throw new Unusable("The file of approved releases is not valid");
      if (!pins.includes(name)) throw new Unusable("The live release isn't in the file of approved releases");
    }
    const data = await readFile(join(this.root, "manifests", name + ".json"));
    if (digest(data) !== name) throw new Unusable("The manifest doesn't match its digest");
    const manifest = parse<Manifest>(data, isManifest, "The manifest");
    if (new Set(manifest.graphs.map(graph => graph.id)).size !== manifest.graphs.length) {
      throw new Unusable("The manifest lists a graph twice");
    }
    const { graphs } = this.trust;
    if (graphs && !manifest.graphs.every(graph => [graph, graph.before ?? graph].every(one => graphs.includes(one.sha256) && graphs.includes(one.rdf)))) {
      throw new Unusable("The release holds something other than the synthetic demo data");
    }
    return manifest;
  }
}
