/** A server on a throwaway release directory, reached the way a browser reaches it. */
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Reply } from "../contract/explorer.ts";
import type { Active, GraphEntry } from "../contract/release.ts";
import type { AccessCatalog } from "../contract/session.ts";
import { digest } from "../engine/digest.ts";
import { EXTENDED, openPolicy, publish, STANDARD, twoAudiences, type Fixture } from "../engine/fixture.ts";
import { resolve, type AccessProvider } from "../server/access.ts";
import { application, type Options } from "../server/app.ts";
import { Pool, type PoolOptions } from "../server/pool.ts";
import { ReleaseDirectory, type Trust } from "../server/releases.ts";
import { Sessions } from "../server/sessions.ts";
import { codeSignIn } from "../server/signin.ts";
import { SparqlPool, type SparqlOptions } from "../server/sparql.ts";
import { MemoryViews } from "../server/views.ts";

export const ORIGIN = "http://127.0.0.1:8061";
export const people: AccessCatalog = {
  v: 1,
  roles: { scientist: ["read", "save", "share", "history"], steward: ["read", "save", "propose"] },
  audiences: { standard: STANDARD, extended: EXTENDED },
  people: [
    { issuer: "urn:test", subject: "Reader", roles: ["scientist"], audiences: ["standard"] },
    { issuer: "urn:test", subject: "Reviewer", roles: ["scientist", "steward"], audiences: ["extended"] },
  ],
};

/** Writes releases the way the Release step does. */
export class Directory {
  readonly path = mkdtempSync(join(tmpdir(), "procyon-test-"));
  live: Fixture;

  constructor(fixture = twoAudiences()) {
    for (const folder of ["manifests", "graphs", "rdf"]) mkdirSync(join(this.path, folder));
    this.live = this.write(fixture);
  }

  /** Activates a release. `change` can spoil it first, or set what the pointer says. */
  write(next: Fixture, active: Partial<Active> = {}, change: (graphs: GraphEntry[]) => void = () => {}): Fixture {
    const fixture = this.live ? publish(this.live, next) : next;
    for (const [sha256, file] of fixture.files) writeFileSync(join(this.path, "graphs", sha256 + ".json"), JSON.stringify(file));
    for (const [sha256, text] of fixture.rdf) writeFileSync(join(this.path, "rdf", sha256 + ".nq"), text);
    const manifest = structuredClone(fixture.manifest);
    change(manifest.graphs);
    const text = JSON.stringify(manifest);
    writeFileSync(join(this.path, "manifests", digest(text) + ".json"), text);
    this.point({ current: digest(text), ...active });
    return this.live = fixture;
  }

  private active: Active = { v: 1, current: "", previous: [], late: [], quarantined: [] };
  point(change: Partial<Active>) {
    Object.assign(this.active, change);
    writeFileSync(join(this.path, "next"), JSON.stringify(this.active));
    renameSync(join(this.path, "next"), join(this.path, "active.json"));
  }

  remove() {
    rmSync(this.path, { recursive: true, force: true });
  }
}

export interface Setup {
  directory?: Directory;
  access?: AccessProvider;
  trust?: Trust;
  pool?: Partial<PoolOptions>;
  sparql?: Partial<SparqlOptions>;
  options?: Partial<Options>;
}
const cleanup: (() => void)[] = [];
export const clean = () => { for (const task of cleanup.splice(0)) task(); };

export function server({ directory = new Directory(), access, trust, pool: poolOptions, sparql: sparqlOptions, options }: Setup = {}) {
  const log: { event: string; detail?: string }[] = [];
  const report = (event: string, detail?: string) => { log.push({ event, detail }); };
  const codes = new Map<string, string>();
  const releases = new ReleaseDirectory(directory.path, report, trust);
  const pool = new Pool({ file: name => releases.file(name), policy: openPolicy, report, ...poolOptions });
  const sparql = new SparqlPool({ file: name => releases.rdf(name), policy: openPolicy, report, ...sparqlOptions });
  cleanup.push(() => { pool.close(); sparql.close(); directory.remove(); });
  const respond = application({
    origins: [ORIGIN], signIn: codeSignIn("demo", "urn:test", ["Reader", "Reviewer", "Visitor"], (person, code) => codes.set(person, code)),
    access: access ?? { decide: who => Promise.resolve(resolve(people, who)) },
    releases, pool, sparql, report, sessions: new Sessions(60), views: new MemoryViews(),
    assets: new Map([["/", new Response("<!doctype html>")]]), title: "Test", isolation: "workers", ...options,
  });
  const send = (path: string, { cookie = "", ...init }: RequestInit & { cookie?: string } = {}) => respond(new Request(ORIGIN + path, {
    ...init, headers: { host: new URL(ORIGIN).host, cookie, ...init.headers },
  }));
  const post = (path: string, input: unknown, cookie = "", headers: HeadersInit = {}, signal?: AbortSignal) => send(path, {
    method: "POST", body: JSON.stringify(input), cookie, signal, headers: { origin: ORIGIN, "content-type": "application/json", ...headers },
  });
  async function signIn(person: string) {
    const response = await post("/sign-in", { code: codes.get(person) });
    const cookie = response.headers.get("set-cookie")!.split(";")[0];
    return {
      cookie,
      call: (path: string, input: unknown = {}, signal?: AbortSignal) => post(path, input, cookie, {}, signal),
      ask: async (op: string, input: unknown = {}, signal?: AbortSignal) =>
        await (await post("/rpc", { v: 1, op, input }, cookie, {}, signal)).json() as Reply,
    };
  }
  return { directory, log, codes, pool, sparql, send, post, signIn };
}
