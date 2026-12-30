/** The synthetic demo. It runs on this computer only, and serves nothing but the records in demo/. */
import { existsSync } from "node:fs";
import { join } from "node:path";
import people from "../demo/access.json";
import approved from "../demo/approved.json";
import policy from "../demo/policy.json";
import type { Policy } from "../contract/release.ts";
import type { AccessCatalog } from "../contract/session.ts";
import { resolve, type AccessProvider } from "./access.ts";
import { application, listen } from "./app.ts";
import { readAssets } from "./http.ts";
import { report, whereabouts, type Report } from "./log.ts";
import { Pool } from "./pool.ts";
import { ReleaseDirectory, Unusable, type ReleaseSource } from "./releases.ts";
import { Sessions } from "./sessions.ts";
import { codeSignIn, type CodeSignIn } from "./signin.ts";
import { SparqlPool } from "./sparql.ts";
import { MemoryViews } from "./views.ts";
import { webDirectory } from "./host.ts";

const ISSUER = "urn:procyon:demo";
const PORT = 8061;
export const ORIGINS = [`http://127.0.0.1:${PORT}`, `http://localhost:${PORT}`];
export const PEOPLE = { Reader: "sees record set A", Reviewer: "sees record sets A and B", Visitor: "has no access" };
export const NOTICE = "A recorded connection is not evidence of safety, potency, specificity or clinical suitability.";

/** What needs no sign-in provider never starts in production or beside settings for real data. */
export function onlyHere(env: Record<string, string | undefined>) {
  if (env.NODE_ENV === "production" || Object.keys(env).some(name => name.startsWith("PROCYON_"))) {
    throw new Unusable("This doesn't start in production or beside settings for a real deployment");
  }
}

/** Where to listen. Beyond loopback only inside a container, whose port Compose publishes on loopback. */
export function place(args: string[], env: Record<string, string | undefined>, inContainer: boolean): { hostname: string; releases: string } {
  const [mode, ...rest] = args;
  if (rest.length || mode !== "--local" && mode !== "--container") throw new Unusable("Start the demo with --local");
  onlyHere(env);
  if (mode === "--local") return { hostname: "127.0.0.1", releases: ".local/releases" };
  if (!inContainer) throw new Unusable("--container only works inside a container");
  return { hostname: "0.0.0.0", releases: "/releases" };
}

export interface DemoParts { signIn: CodeSignIn; releases: ReleaseSource; assets: Map<string, Response>; report: Report; access?: AccessProvider }
export function demo({ signIn, releases, assets, report, access }: DemoParts) {
  const pool = new Pool({ file: digest => releases.file(digest), policy: policy as Policy, report });
  const sparql = new SparqlPool({ file: digest => releases.rdf(digest), policy: policy as Policy, report });
  const respond = application({
    origins: ORIGINS, signIn, releases, pool, sparql, assets, report, sessions: new Sessions(60), views: new MemoryViews(),
    access: access ?? { decide: who => Promise.resolve(resolve(people as AccessCatalog, who)) },
    title: "Procyon", notice: NOTICE, start: "target014", isolation: "workers",
  });
  return { respond, pool, sparql };
}

export const demoReleases = (directory: string, report: Report) => new ReleaseDirectory(directory, report, { graphs: approved });

async function start() {
  const inContainer = ["/.dockerenv", "/run/.containerenv"].some(existsSync);
  const { hostname, releases: directory } = place(process.argv.slice(2), process.env, inContainer);
  if (!existsSync(join(directory, "active.json"))) throw new Unusable("There is no demo release yet. Run: bun run demo:data");
  const releases = demoReleases(directory, report);
  await releases.live();
  let running = false;
  const link = (person: string, code: string) => `  ${person.padEnd(9)} ${ORIGINS[0]}/#code=${code}`;
  const first: string[] = [];
  const signIn = codeSignIn("demo", ISSUER, Object.keys(PEOPLE), (person, code) => {
    if (running) console.log(`Next sign-in link:\n${link(person, code)}`);
    else first.push(`${link(person, code)}  ${PEOPLE[person as keyof typeof PEOPLE]}`);
  });
  const { respond } = demo({ signIn, releases, assets: readAssets(webDirectory), report });
  listen(respond, hostname, PORT);
  running = true;
  console.log(`The Procyon demo is running, with synthetic records only.\nOpen one of these links. Each works once.\n\n${first.join("\n")}\n\nPress Ctrl+C to stop.`);
}

if (import.meta.main) {
  start().catch((error: unknown) => {
    console.error(error instanceof Unusable ? error.message : whereabouts(error));
    process.exit(1);
  });
}
