/** Opens someone's own files on their own computer, for them alone, and keeps nothing afterwards. */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AccessProvider } from "./access.ts";
import { application, listen } from "./app.ts";
import { onlyHere } from "./demo.ts";
import { webDirectory } from "./host.ts";
import { readAssets } from "./http.ts";
import { whereabouts, type Report } from "./log.ts";
import { Pool, Refused } from "./pool.ts";
import { release } from "./release.ts";
import { readPolicy, ReleaseDirectory, Unusable } from "./releases.ts";
import { Sessions } from "./sessions.ts";
import { codeSignIn } from "./signin.ts";
import { SparqlPool } from "./sparql.ts";

const HOURS = 12;
/** One for each of several ontologies that are open at the same time. */
const PORTS = Array.from({ length: 10 }, (_, i) => 8062 + i);
const PERSON = "On this computer";

async function start(args: string[]) {
  onlyHere(process.env);
  if (!args.some(arg => !arg.startsWith("-"))) throw new Unusable("Name at least one file, for example: bun run open examples/immunology.ttl");
  const folder = mkdtempSync(join(tmpdir(), "procyon-open-"));
  process.on("exit", () => rmSync(folder, { recursive: true, force: true }));
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => process.exit(0));

  const sources = join(folder, "sources"), directory = join(folder, "releases");
  if (!await release("draft", ...args, "--into", sources, "--to", directory)) throw new Unusable("Nothing was opened.");
  const { title, start } = JSON.parse(readFileSync(join(sources, "open.json"), "utf8")) as { title: string; start: string };
  const report: Report = (event, detail) => console.error(detail ?? event);
  const releases = new ReleaseDirectory(directory, report);
  const { graphs } = await releases.live();
  const policy = await readPolicy(join(sources, "policy.json"));
  const pool = new Pool({ file: digest => releases.file(digest), policy, report, idle: HOURS * 3_600_000 });
  const sparql = new SparqlPool({ file: digest => releases.rdf(digest), policy, report });
  await ready(() => pool.run({ graphs, late: [] }, { kind: "ask", request: { v: 1, op: "catalog", input: { limit: 1 } } }));

  const access: AccessProvider = { decide: () => Promise.resolve({ graphs: graphs.map(graph => graph.id), capabilities: ["read", "export", "query"], revision: "own" }) };
  const codes: string[] = [];
  let address: string | undefined;
  const signIn = codeSignIn("local", "urn:procyon:local", [PERSON], (_, code) => {
    codes.push(code);
    if (address) console.log(`To open it in another browser too, use this link:\n\n  ${address}/#code=${code}\n`);
  });
  for (const port of PORTS) {
    const origin = `http://127.0.0.1:${port}`;
    const respond = application({
      origins: [origin, `http://localhost:${port}`], signIn, access, releases, pool, sparql, report, title, start,
      assets: readAssets(webDirectory), sessions: new Sessions(HOURS * 60), isolation: "dedicated",
    });
    try {
      listen(respond, "127.0.0.1", port);
      address = origin;
      break;
    } catch (error) {
      if ((error as { code?: string }).code !== "EADDRINUSE") throw error;
    }
  }
  if (!address) throw new Unusable(`Every port from ${PORTS[0]} to ${PORTS.at(-1)} is in use. Stop another Procyon first`);
  console.log(`\nOpen this link. It works once, and only on this computer.\n\n  ${address}/#code=${codes[0]}\n\nPress Ctrl+C to stop. Nothing is kept after that.\n`);
}

/** A large index takes longer to load than anyone should wait for one answer. */
async function ready(ask: () => Promise<unknown>) {
  for (;;) {
    try {
      return await ask();
    } catch (error) {
      if (!(error instanceof Refused) || error.reason !== "starting") throw new Unusable("The data can't be shown");
    }
  }
}

if (import.meta.main) {
  start(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Unusable ? error.message : whereabouts(error));
    process.exit(1);
  });
}
