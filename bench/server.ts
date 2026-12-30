/**
 * What readers wait for: whole requests over HTTP, through sign-in, access checks and the
 * worker, with many people asking at once.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { cpus, tmpdir, totalmem } from "node:os";
import { join } from "node:path";
import type { Inputs, Op, Reply } from "../contract/explorer.ts";
import type { AccessCatalog } from "../contract/session.ts";
import { openPolicy } from "../engine/fixture.ts";
import { resolve } from "../server/access.ts";
import { application, listen } from "../server/app.ts";
import { Pool } from "../server/pool.ts";
import { ReleaseDirectory } from "../server/releases.ts";
import { Sessions } from "../server/sessions.ts";
import { codeSignIn } from "../server/signin.ts";
import { writeRelease } from "./release.ts";
import { HUB, synthetic } from "./synthetic.ts";

const [records, links, people, rounds] = [500_000, 1_000_000, 50, 40].map((value, i) => Number(process.argv[2 + i] ?? value));
const PORT = 8099, ORIGIN = `http://127.0.0.1:${PORT}`;
const root = mkdtempSync(join(tmpdir(), "procyon-bench-"));
const names = Array.from({ length: people }, (_, i) => "Person " + i);
// Half of them may read the conclusions too, so two separate indexes are at work.
const catalog: AccessCatalog = {
  v: 1, roles: { reader: ["read"] }, audiences: { narrow: ["terms", "a"], wide: ["terms", "a", "ac"] },
  people: names.map((subject, i) => ({ issuer: "urn:bench", subject, roles: ["reader"], audiences: [i % 2 ? "wide" : "narrow"] })),
};

try {
  const files = synthetic(records, links);
  const facts = files.reduce((sum, { entry: { counts } }) => sum + counts.facts + counts.values, 0);
  writeRelease(root, files);
  files.length = 0;
  Bun.gc(true);
  const report = (event: string, detail?: string) => console.error(event, detail);
  const releases = new ReleaseDirectory(root, report);
  const pool = new Pool({ file: name => releases.file(name), policy: openPolicy, report, deadline: 30_000 });
  const codes: string[] = [];
  const server = listen(application({
    origins: [ORIGIN], signIn: codeSignIn("demo", "urn:bench", names, (_, code) => codes.push(code)), access: { decide: who => Promise.resolve(resolve(catalog, who)) },
    releases, pool, report, sessions: new Sessions(60), assets: new Map(), title: "Bench", isolation: "workers",
  }), "127.0.0.1", PORT);
  const post = (path: string, input: unknown, cookie = "") => fetch(ORIGIN + path, {
    method: "POST", body: JSON.stringify(input), headers: { origin: ORIGIN, "content-type": "application/json", cookie },
  });
  const cookies = await Promise.all(codes.slice(0, people).map(async code => (await post("/sign-in", { code })).headers.get("set-cookie")!.split(";")[0]));

  let start = performance.now();
  await Promise.all(cookies.slice(0, 2).map(cookie => post("/rpc", { v: 1, op: "catalog", input: {} }, cookie).then(response => response.text())));
  const ready = performance.now() - start;
  console.log(`${cpus()[0].model}, ${cpus().length} cores, ${(totalmem() / 2 ** 30).toFixed(0)} GB. Bun ${Bun.version}`);
  console.log(`${records.toLocaleString("en")} records, ${facts.toLocaleString("en")} facts, ${people} people at once, two separate indexes`);
  console.log(`Both indexes ready after ${(ready / 1000).toFixed(1)} s\n`);

  const pick = (n: number) => "e" + String((n * 7919) % records).padStart(7, "0");
  const hub = { id: HUB, predicate: "recorded", direction: "out" } as const;
  const steps: { [K in Op]?: [string, (n: number) => Inputs[K]] }[] = [
    { search: ["Search as someone types", n => ({ text: "receptor 0" + (n % 1000) })] },
    { describe: ["Open a record", n => ({ id: pick(n) })] },
    { relationshipCounts: ["Count its links", n => ({ id: pick(n) })] },
    { expand: ["Follow a link, 25", () => hub] },
    { expand: ["Follow a link, 500", n => ({ ...hub, limit: 500 - n % 3 })] },
    { path: ["Find a path", n => ({ from: pick(n), to: pick(n + 1), hops: 20 })] },
    { pattern: ["Ask a question", n => ({ type: "Target", where: [{ predicate: "recorded", direction: "out", count: 2 + n % 7 }, { predicate: "status", test: "is", value: "draft" }] })] },
    { totals: ["Count by linked class", n => ({ type: "Target", where: [{ predicate: "recorded", direction: "out", count: 2 + n % 7 }], by: [{ by: "class", along: [{ predicate: "recorded", direction: "out" }] }] })] },
  ];
  const times = new Map<string, number[]>();
  const failures = new Map<string, number>();
  start = performance.now();
  await Promise.all(cookies.map(async (cookie, person) => {
    for (let round = 0; round < rounds; round++) {
      for (const step of steps) {
        const [[op, [name, input]]] = Object.entries(step) as [Op, [string, (n: number) => unknown]][];
        const from = performance.now();
        const reply = await (await post("/rpc", { v: 1, op, input: input(person * 1000 + round) }, cookie)).json() as Reply;
        times.set(name, [...times.get(name) ?? [], performance.now() - from]);
        if (!reply.data) failures.set(`${name}: ${reply.reason}`, (failures.get(`${name}: ${reply.reason}`) ?? 0) + 1);
      }
    }
  }));
  const seconds = (performance.now() - start) / 1000;
  console.log("Request                       p50        p95        p99   (ms)");
  for (const [name, all] of times) {
    all.sort((a, b) => a - b);
    const at = (part: number) => all[Math.min(Math.floor(all.length * part), all.length - 1)].toFixed(1).padStart(9);
    console.log(`${name.padEnd(24)}${at(0.5)}  ${at(0.95)}  ${at(0.99)}`);
  }
  const total = [...times.values()].reduce((sum, all) => sum + all.length, 0);
  console.log(`\n${total.toLocaleString("en")} requests in ${seconds.toFixed(1)} s, ${(total / seconds).toFixed(0)} a second. Without data: ${[...failures].map(([why, n]) => `${why} (${n})`).join(", ") || "none"}`);
  pool.close();
  await server.stop(true);
} finally {
  rmSync(root, { recursive: true });
}
