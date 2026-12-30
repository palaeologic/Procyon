/** Opens someone's own files or databases on their own computer, for them alone, and keeps nothing afterwards. */
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AccessProvider } from "./access.ts";
import { application, listen, type Options } from "./app.ts";
import { onlyHere } from "./demo.ts";
import { readAssets, webDirectory } from "./http.ts";
import { openLive } from "./live.ts";
import { whereabouts, type Report } from "./log.ts";
import { Pool, Refused } from "./pool.ts";
import { problemOf, release } from "./release.ts";
import { readPolicy, ReleaseDirectory, Unusable } from "./releases.ts";
import { Sessions } from "./sessions.ts";
import { codeSignIn } from "./signin.ts";
import { SparqlPool } from "./sparql.ts";
import { gather, isSafe, sort } from "../sources/index.ts";
import type { Policy } from "../contract/release.ts";
import sequences from "../release/sequences.json";

const HOURS = 12;
/** One for each of several ontologies that are open at the same time. */
const PORTS = Array.from({ length: 10 }, (_, i) => 8062 + i);
const PERSON = "On this computer";
const report: Report = (event, detail) => { if (event !== "release-changed") console.error(detail ?? event); };

type Data = Pick<Options, "releases" | "pool" | "sparql" | "title" | "start">;

/** Reads everything into a checked release of its own, so that "Why?" works. With `every`, does so again and again. */
async function snapshot(args: string[], every?: number): Promise<{ data: Data; follow?: () => Promise<never> }> {
  const folder = mkdtempSync(join(tmpdir(), "procyon-open-"));
  process.on("exit", () => rmSync(folder, { recursive: true, force: true }));
  const imported = join(folder, "imported"), sources = join(folder, "sources"), directory = join(folder, "releases");
  const read = async (again = false) => {
    rmSync(sources, { recursive: true, force: true });
    try {
      // Someone may have changed the mapping that the first time wrote.
      const files = await gather(again ? option(args, "--write-mapping")[0] : args, imported, { apart: true, say: again ? () => {} : undefined });
      // The rows of a table are what someone wants to see, however few there are.
      if (existsSync(imported) && !args.includes("--show")) files.push("--show", "instances");
      const command = ["draft", ...files, "--into", sources, "--to", directory];
      const problem = again ? await problemOf(...command) : await release(...command) ? undefined : "Nothing was opened.";
      if (problem) throw new Unusable(problem);
    } finally {
      rmSync(imported, { recursive: true, force: true });
    }
  };
  const { databases, apis } = sort(args);
  /** Changes when someone saves one of the files. Databases and APIs don't say when they change. */
  const mark = () => databases.length + apis.length ? undefined
    : args.filter(existsSync).map(file => { const { mtimeMs, size } = statSync(file); return `${mtimeMs} ${size}`; }).join();
  const first = mark();
  await read();
  const { title, start } = JSON.parse(readFileSync(join(sources, "open.json"), "utf8")) as { title: string; start: string };
  const releases = new ReleaseDirectory(directory, report);
  const policy = await readPolicy(join(sources, "policy.json"));
  const pool = new Pool({ file: digest => releases.file(digest), policy, report, idle: HOURS * 3_600_000 });
  const sparql = new SparqlPool({ file: digest => releases.rdf(digest), policy, report });
  const { graphs } = await releases.live();
  await ready(() => pool.run({ graphs, late: [] }, { kind: "ask", request: { v: 1, op: "catalog", input: { limit: 1 } } }));
  const version = async () => (await releases.live()).graphs.map(graph => graph.sha256).join();
  const again = async () => {
    const before = await version();
    await read(true);
    return await version() !== before;
  };
  return { data: { releases, pool, sparql, title, start }, ...(every ? { follow: () => follow(every, first, mark, again) } : {}) };
}

/** Calls `read`, which says whether there is something new, unless the `mark` is still the same. A problem is reported once, and changes nothing. */
async function follow(every: number, known: string | undefined, mark: () => string | undefined, read: () => Promise<boolean>): Promise<never> {
  const say = (text: string) => { console.log(`${new Date().toLocaleTimeString("en-GB")}  ${text}`); };
  let problem = "";
  for (;;) {
    await Bun.sleep(every);
    try {
      const now = mark();
      if (now !== undefined && now === known) continue;
      known = now;
      if (await read()) say("There is something new. The page offers to show it.");
      else if (problem) say("Everything can be read again, and nothing is new.");
      problem = "";
    } catch (error) {
      const found = (isSafe(error) ? error.message : whereabouts(error)).replace(/\.?$/, ".");
      if (found !== problem) say(`${found} What was read before stays.`);
      problem = found;
    }
  }
}

/** Asks the databases for every answer, and copies nothing. */
async function live(args: string[]): Promise<{ data: Data; follow?: undefined }> {
  const [rest, policy] = option(args, "--policy");
  const databases = await openLive(rest, { policy: policy ? await readPolicy(policy) : sequences as Policy, report });
  return { data: { releases: databases, pool: databases, title: databases.title } };
}

function option(args: string[], name: string): [rest: string[], value?: string] {
  const place = args.indexOf(name);
  return place < 0 ? [args] : [args.toSpliced(place, 2), args[place + 1]];
}

/** A time such as 30s, 5m or 2h, in milliseconds. */
function duration(text = ""): number {
  const [, number, unit] = /^(\d{1,3})([smh])$/.exec(text) ?? [], units: Record<string, number> = { s: 1000, m: 60_000, h: 3_600_000 };
  if (!Number(number)) throw new Unusable("--every needs a time, such as 30s, 5m or 2h");
  // No timer waits longer than that.
  return Math.min(Number(number) * units[unit], 2 ** 31 - 1);
}

async function start(given: string[]) {
  onlyHere(process.env);
  const [args, time] = option(given, "--every"), every = given.includes("--every") ? duration(time) : undefined;
  if (!args.some(arg => !arg.startsWith("-"))) throw new Unusable("Name at least one file or database, for example: bun run open examples/immunology.ttl");
  if (every && args.includes("--live")) throw new Unusable("--live already asks for every answer, so leave out --every");
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => process.exit(0));
  const { data, follow } = args.includes("--live") ? await live(args.filter(arg => arg !== "--live")) : await snapshot(args, every);
  // Only what is read again has earlier versions.
  const access: AccessProvider = { decide: async () => ({
    graphs: (await data.releases.live()).graphs.map(graph => graph.id), capabilities: ["read", "export", "query", ...every ? ["history" as const] : []], revision: "own",
  }) };
  const codes: string[] = [];
  let address: string | undefined;
  const signIn = codeSignIn("local", "urn:procyon:local", [PERSON], (_, code) => {
    codes.push(code);
    if (address) console.log(`To open it in another browser too, use this link:\n\n  ${address}/#code=${code}\n`);
  });
  for (const port of PORTS) {
    const origin = `http://127.0.0.1:${port}`;
    const respond = application({
      ...data, origins: [origin, `http://localhost:${port}`], signIn, access, report,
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
  void follow?.();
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
    console.error(isSafe(error) ? error.message : whereabouts(error));
    process.exit(1);
  });
}
