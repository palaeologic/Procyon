import type { Bundle } from "../snapshot.ts";
import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

export const token = () => randomBytes(32).toString("base64url");
export const sha = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
export const validId = (id: unknown): id is string =>
  typeof id === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(id);

export interface Identity { issuer: string; subject: string }
export interface Decision {
  graphs: string[];
  capabilities: string[];
  revision: string;
}
export interface Access {
  decide(who: Identity): Promise<Decision>;
}
export const denied = (): Decision => ({ graphs: [], capabilities: [], revision: "none" });
export const keyOf = (user: Identity) => sha(JSON.stringify([user.issuer, user.subject]));

export function decision(input: unknown): Decision {
  const d = input as Decision;
  if (!d || !validId(d.revision) || !Array.isArray(d.graphs) ||
      !d.graphs.every(validId) || !Array.isArray(d.capabilities) ||
      !d.capabilities.every(validId) || !d.capabilities.includes("read") || !d.graphs.length) return denied();
  return { graphs: [...new Set(d.graphs)].sort(),
    capabilities: [...new Set(d.capabilities)].sort(), revision: d.revision };
}

// Read on each request. Multiple matching entries are ambiguous and cannot be merged.
export class Catalog implements Access {
  constructor(private load: () => Promise<(Identity & Decision)[]>) {}
  async decide(who: Identity) {
    const matches = (await this.load()).filter(a => a.issuer === who.issuer && a.subject === who.subject);
    return matches.length === 1 ? decision(matches[0]) : denied();
  }
}

export function secureUrl(value: string) {
  const u = new URL(value);
  if (u.protocol !== "https:" || u.username || u.password || u.search || u.hash) throw Error("HTTPS required");
  return u;
}

export class HostAccess implements Access {
  constructor(private url: URL, private credential: string) {
    secureUrl(url.href);
    if (!credential) throw Error("Missing host credential");
  }
  async decide(who: Identity) {
    const response = await fetch(this.url, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(1500),
      headers: { "content-type": "application/json", authorization: "Bearer " + this.credential },
      body: JSON.stringify({ v: 1, issuer: who.issuer, subject: who.subject }),
    });
    if (!response.ok) throw Error("Permission service unavailable");
    const result = await response.json() as Identity & { v: number; expiresAt: string };
    if (result.v !== 1 || result.issuer !== who.issuer || result.subject !== who.subject ||
        !(Date.parse(result.expiresAt) > Date.now() + 3000)) return denied();
    return decision(result);
  }
}

export interface ReleaseSource {
  read(): Promise<{ current: Bundle; previous?: Bundle }>;
  late(): Promise<string[]>;
}

/** A trusted external pin binds the catalog, projection and RDF bytes as a unit.
 * Hosts provide one exact scope per serving environment. */
export class MountedRelease implements ReleaseSource {
  constructor(private root: string, private pin: string, private priorPin?: string) {}
  private async open(name: string, pin: string): Promise<Bundle> {
    const data = await readFile(resolve(this.root, name + ".json"));
    if (!pin || sha(data) !== pin) throw Error("Release pin mismatch");
    const result: Bundle = JSON.parse(data.toString());
    if (result.v !== 1 || result.validation !== "passed" ||
        result.graphs.some(g => g.state !== "released") ||
        sha(await readFile(resolve(this.root, name + ".nq"))) !== result.rdfChecksum)
      throw Error("Unusable release");
    return result;
  }
  async read() {
    return { current: await this.open("current", this.pin),
      previous: this.priorPin ? await this.open("previous", this.priorPin) : undefined };
  }
  async late(): Promise<string[]> {
    try {
      const flags = JSON.parse(await readFile(resolve(this.root, "failed.json"), "utf8"));
      if (!Array.isArray(flags) || !flags.every(validId)) throw Error("Bad freshness status");
      return flags;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw e;
    }
  }
}
