/** SPARQL in processes of its own: what one query can take, and what happens to the others meanwhile. */
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { EXTENDED, openPolicy, STANDARD, twoAudiences } from "../engine/fixture.ts";
import { readable } from "../engine/readable.ts";
import type { Refused } from "../server/pool.ts";
import { ReleaseDirectory } from "../server/releases.ts";
import { SparqlPool, type SparqlOptions } from "../server/sparql.ts";
import { Directory } from "./setup.ts";

const cleanup: (() => void)[] = [];
afterEach(() => { for (const task of cleanup.splice(0)) task(); });

function setup(options: Partial<SparqlOptions> = {}) {
  const directory = new Directory();
  const log: string[] = [];
  const releases = new ReleaseDirectory(directory.path, () => {});
  const pool = new SparqlPool({ file: name => releases.rdf(name), policy: openPolicy, report: (event, detail) => log.push(`${event}: ${detail}`), ...options });
  cleanup.push(() => { pool.close(); directory.remove(); });
  /** The rows of an answer, or why there is none. */
  const ask = async (query: string, granted = STANDARD, signal?: AbortSignal) => {
    const plan = { graphs: readable(directory.live.manifest, granted), late: [] };
    const answer = await pool.ask(plan, { query, accept: "text/csv", from: [], named: [] }, signal).catch((error: Refused) => error.reason);
    return typeof answer === "string" ? answer : "body" in answer ? answer.body.trim().split("\r\n").slice(1).join(" ") : answer.problem;
  };
  const process = (granted = STANDARD) => pool["datasets"].get(readable(directory.live.manifest, granted).map(graph => graph.id).join(" "))!["child"]!.pid;
  return { directory, releases, log, pool, ask, process };
}

const RECORDS = "SELECT (COUNT(DISTINCT ?s) AS ?n) { ?s <http://www.w3.org/2000/01/rdf-schema#label> ?o FILTER(STRSTARTS(STR(?s), \"https://example.org/id/\")) }";
/** Counts combinations one by one, for days. */
const ENDLESS = `SELECT (COUNT(*) AS ?n) { ${"abcdefgh".replace(/./g, "?$&1 ?$&2 ?$&3 . ")} }`;
/** Wants to sort all of them. */
const HUNGRY = `SELECT ?a1 { ${"abcdefgh".replace(/./g, "?$&1 ?$&2 ?$&3 . ")} } ORDER BY ?h3`;
const DEEP = `SELECT * { ${"{".repeat(5000)}${"}".repeat(5000)} }`;

const runs = (pid: number) => {
  try { return process.kill(pid, 0); } catch { return false; }
};
const ends = async (pid: number) => {
  for (let i = 0; i < 200 && runs(pid); i++) await Bun.sleep(20);
  expect(runs(pid)).toBe(false);
};

describe("each exact set of graphs", () => {
  test("has a process of its own, which gets its own files and no settings of the server", async () => {
    const spawn = spyOn(Bun, "spawn");
    const { ask, process, pool } = setup();
    expect(await Promise.all([ask(RECORDS), ask(RECORDS, EXTENDED), ask(RECORDS)])).toEqual(["6", "7", "6"]);
    expect(process()).not.toBe(process(EXTENDED));
    expect([...pool["datasets"].values()].map(dataset => dataset["graphs"].map(({ id }) => id))).toEqual([["a", "a-calculated", "terms"], ["a", "a-calculated", "b", "b-calculated", "terms"]]);
    expect(spawn.mock.calls.map(([, options]) => (options as { env: unknown }).env)).toEqual(Array(2).fill({ BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" }));
    spawn.mockRestore();
  });

  test("moves on with a new release, and doesn't notice one that only changes hidden graphs", async () => {
    const { ask, process, directory } = setup();
    expect(await ask(RECORDS)).toBe("6");
    const before = process();
    directory.write(twoAudiences(drafts => { drafts[3].items!.extra = { label: "Another hidden one", type: "Receptor" }; }));
    expect(await ask(RECORDS)).toBe("6");
    expect(process()).toBe(before);
    directory.write(twoAudiences(drafts => { drafts[1].items!.r3 = { label: "Receptor 3", type: "Receptor" }; }));
    expect(await ask(RECORDS)).toBe("7");
    await ends(before);
  });

  test("makes room for another when nobody uses it", async () => {
    const { ask, process } = setup({ most: 1 });
    expect(await ask(RECORDS)).toBe("6");
    const first = process();
    expect(await ask(RECORDS, EXTENDED)).toBe("7");
    await ends(first);
  });

  test("leaves it to the server what Ctrl+C means", async () => {
    const { ask, process, log } = setup();
    await ask(RECORDS);
    const before = process();
    globalThis.process.kill(before, "SIGINT");
    await Bun.sleep(100);
    expect(await ask(RECORDS)).toBe("6");
    expect([process(), log]).toEqual([before, []]);
  });

  test("does without a process when the computer has no room for one, at the start and later", async () => {
    const { ask, log } = setup({ deadline: 300 });
    const refuse = () => spyOn(Bun, "spawn").mockImplementation(() => { throw new Error("EAGAIN"); });
    let spawn = refuse();
    expect([await ask(RECORDS), await ask(RECORDS)]).toEqual(["unavailable", "unavailable"]);
    spawn.mockRestore();
    expect(await ask(RECORDS, EXTENDED)).toBe("7");
    spawn = refuse();
    const [endless, next] = [ask(ENDLESS, EXTENDED), ask(RECORDS, EXTENDED)];
    expect([await endless, await next]).toEqual(["timeout", "unavailable"]);
    spawn.mockRestore();
    expect(log).toEqual(["graphs-refused: SPARQL can't be started", "query-stopped: It took too long", "graphs-refused: SPARQL can't be started"]);
  });

  test("is refused when its RDF is damaged, and only its own readers notice", async () => {
    const { ask, log, directory, releases } = setup();
    writeFileSync(releases.rdf(directory.live.manifest.graphs.find(({ id }) => id === "b")!.rdf), "");
    expect(await ask(RECORDS, EXTENDED)).toBe("unavailable");
    expect(await ask(RECORDS, EXTENDED)).toBe("unavailable");
    expect(await ask(RECORDS)).toBe("6");
    expect(log).toEqual(["graphs-refused: b: its RDF doesn't match its digest"]);
  });
});

describe("a query that takes too much", () => {
  test("is really stopped, and the ones behind it are answered", async () => {
    const { ask, log, process } = setup({ deadline: 700 });
    await ask(RECORDS);
    const first = process();
    const start = performance.now();
    const endless = ask(ENDLESS), next = ask(RECORDS);
    expect(await endless).toBe("timeout");
    expect(performance.now() - start).toBeWithin(600, 1500);
    await ends(first);
    expect(await next).toBe("6");
    expect(log).toEqual(["query-stopped: It took too long"]);
  });

  test("can't use up the computer's memory or crash anything else", async () => {
    const { ask, log, process } = setup();
    for (const query of [HUNGRY, DEEP]) {
      await ask(RECORDS);
      const before = process();
      expect(await ask(query)).toBe("budget");
      await ends(before);
      expect(await ask(RECORDS)).toBe("6");
    }
    expect(log).toEqual(Array(2).fill("query-stopped: It needed too much memory"));
  });

  test("ends soon after the reader has left", async () => {
    const { ask, process } = setup();
    await ask(RECORDS);
    const first = process(), leave = new AbortController();
    const endless = ask(ENDLESS, STANDARD, leave.signal), next = ask(RECORDS);
    await Bun.sleep(50);
    leave.abort();
    expect(await endless).toBe("cancelled");
    expect(await next).toBe("6");
    await ends(first);
    // One that is nearly done is left alone, which is quicker for everyone.
    const again = process(), short = new AbortController();
    const left = ask(RECORDS, STANDARD, short.signal);
    short.abort();
    expect(await left).toBe("cancelled");
    expect(await ask(RECORDS)).toBe("6");
    expect(process()).toBe(again);
  });

  test("keeps others waiting only so long, and only so many", async () => {
    const { ask } = setup({ deadline: 1500, patience: 300, queue: 3 });
    await ask(RECORDS);
    const endless = ask(ENDLESS);
    expect(await Promise.all([ask(RECORDS), ask(RECORDS), ask(RECORDS)])).toEqual(["starting", "starting", "busy"]);
    expect(await endless).toBe("timeout");
  });

  test("ends with the server, even if someone kills that", async () => {
    const { directory } = setup();
    const server = Bun.spawn([process.execPath, "-e", `
      import { openPolicy, STANDARD } from "./engine/fixture.ts";
      import { SparqlPool } from "./server/sparql.ts";
      const pool = new SparqlPool({ file: name => ${JSON.stringify(directory.path)} + "/rdf/" + name + ".nq", policy: openPolicy, report: () => {} });
      const plan = { graphs: ${JSON.stringify(readable(directory.live.manifest, STANDARD))}, late: [] };
      await pool.ask(plan, { query: "ASK {}", accept: "", from: [], named: [] });
      void pool.ask(plan, { query: ${JSON.stringify(ENDLESS)}, accept: "", from: [], named: [] });
      console.log([...pool.datasets.values()][0].child.pid);
    `], { stdout: "pipe" });
    const { value } = await server.stdout.getReader().read();
    const pid = Number(new TextDecoder().decode(value));
    expect(runs(pid)).toBe(true);
    server.kill("SIGKILL");
    await ends(pid);
  });
});
