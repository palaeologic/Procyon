/**
 * Whether the time an answer takes tells a hidden record from an invented one, or a shared
 * view that starts from a hidden record from one that was deleted. Each question is asked
 * thousands of times about both, in random order, by someone who may see neither. The first
 * line is a control: it compares a visible record with an invented one, and has to show a
 * difference, or the method would prove nothing.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";
import type { View } from "../contract/session.ts";
import { openPolicy } from "../engine/fixture.ts";
import { application, listen } from "../server/app.ts";
import { Pool } from "../server/pool.ts";
import { ReleaseDirectory } from "../server/releases.ts";
import { Sessions } from "../server/sessions.ts";
import { codeSignIn } from "../server/signin.ts";
import { MemoryViews } from "../server/views.ts";
import { writeRelease } from "./release.ts";
import { synthetic } from "./synthetic.ts";

const ROUNDS = Number(process.argv[2] ?? 4000);
const RECORDS = 50_000, PORT = 8096, ORIGIN = `http://127.0.0.1:${PORT}`;
const root = mkdtempSync(join(tmpdir(), "procyon-bench-"));
const [terms, a] = synthetic(RECORDS, 100_000);
// A second set of the same size that only the other person may see. Its records are called h… instead of e…
const b = { entry: { ...a.entry, id: "b", iri: "urn:bench:b", sha256: "b" }, file: { ...a.file, terms: a.file.terms.map(term => term.replace(/^e(?=\d)/, "h")) } };
writeRelease(root, [terms, a, b]);

const report = (event: string, detail?: string) => console.error(event, detail);
const releases = new ReleaseDirectory(root, report);
const pool = new Pool({ file: name => releases.file(name), policy: openPolicy, report });
const codes = new Map<string, string>();
const server = listen(application({
  origins: [ORIGIN], signIn: codeSignIn("demo", "urn:bench", ["Reader", "Reviewer"], (person, code) => codes.set(person, code)), releases, pool, report,
  access: { decide: async ({ subject }) => ({ graphs: subject === "Reader" ? ["terms", "a"] : ["terms", "a", "b"], capabilities: ["read", "save", "share"], revision: subject }) },
  sessions: new Sessions(600), views: new MemoryViews(), assets: new Map(), title: "Bench", isolation: "workers",
}), "127.0.0.1", PORT);

const post = (path: string, input: unknown, cookie = "") => fetch(ORIGIN + path, {
  method: "POST", body: JSON.stringify(input), headers: { origin: ORIGIN, "content-type": "application/json", cookie },
});
const signIn = async (person: string) => (await post("/sign-in", { code: codes.get(person) })).headers.get("set-cookie")!.split(";")[0];
const name = (letter: string, n: number) => letter + String(n).padStart(7, "0");
const some = () => Math.floor(Math.random() * RECORDS);
const visible = () => name("e", some()), hidden = () => name("h", some()), invented = () => name("h", RECORDS * 10 + some());

/** How far apart two samples are, by the rank-sum test. Beyond 3 is unlikely to be chance. */
function distance(one: number[], other: number[]): number {
  const all = [...one.map(value => ({ value, first: true })), ...other.map(value => ({ value, first: false }))].sort((x, y) => x.value - y.value);
  const sum = all.reduce((total, { first }, i) => first ? total + i + 1 : total, 0);
  const [n, m] = [one.length, other.length];
  return (sum - n * (n + m + 1) / 2) / Math.sqrt(n * m * (n + m + 1) / 12);
}
const middle = (values: number[]) => [...values].sort((x, y) => x - y)[values.length >> 1];

try {
  const [reader, reviewer] = [await signIn("Reader"), await signIn("Reviewer")];
  const rpc = (op: string, input: unknown) => ["/rpc", { v: 1, op, input }] as const;
  const view = (seed: string): View => ({ v: 1, seed, steps: [], layout: "radial", table: false });
  const views = await Promise.all(Array.from({ length: 100 }, async () => (await (await post("/views/save", { view: view(hidden()), shared: true }, reviewer)).json() as { id: string }).id));
  const [shared, removed] = [0, 1].map(side => views.filter((_, i) => i % 2 === side));
  for (const id of removed) await post("/views/remove", { id }, reviewer);
  const cases: [string, () => readonly [string, unknown], () => readonly [string, unknown]][] = [
    ["Control: a visible record", () => rpc("describe", { id: visible() }), () => rpc("describe", { id: invented() })],
    ["Open a record", () => rpc("describe", { id: hidden() }), () => rpc("describe", { id: invented() })],
    ["Count its links", () => rpc("relationshipCounts", { id: hidden() }), () => rpc("relationshipCounts", { id: invented() })],
    ["Follow a link", () => rpc("expand", { id: hidden(), predicate: "recorded", direction: "out" }), () => rpc("expand", { id: invented(), predicate: "recorded", direction: "out" })],
    ["Search by identifier", () => rpc("search", { text: hidden() }), () => rpc("search", { text: invented() })],
    ["Find a path to it", () => rpc("path", { from: visible(), to: hidden(), hops: 4 }), () => rpc("path", { from: visible(), to: invented(), hops: 4 })],
    ["Ask why a link is there", () => rpc("explain", { id: `b/${hidden()}/recorded/${hidden()}` }), () => rpc("explain", { id: `x/${invented()}/recorded/${invented()}` })],
    ["Open a shared view", () => ["/views/open", { id: shared[some() % 50] }], () => ["/views/open", { id: removed[some() % 50] }]],
  ];
  console.log(`${cpus()[0].model}. ${ROUNDS.toLocaleString("en")} answers for each side, one at a time\n`);
  console.log("Question                      hidden    invented   (median, ms)   distance");
  for (const [title, one, other] of cases) {
    const times: [number[], number[]] = [[], []];
    for (let i = -200; i < ROUNDS * 2; i++) {
      const side = Math.random() < 0.5 ? 0 : 1;
      const [path, input] = side ? other() : one();
      const start = performance.now();
      await (await post(path, input, reader)).arrayBuffer();
      if (i >= 0) times[side].push(performance.now() - start);
    }
    const apart = distance(times[0], times[1]);
    console.log(`${title.padEnd(27)} ${middle(times[0]).toFixed(3).padStart(8)}  ${middle(times[1]).toFixed(3).padStart(10)}                  ${apart.toFixed(1).padStart(8)}  ${Math.abs(apart) > 3 ? "different" : "no difference found"}`);
  }
} finally {
  pool.close();
  await server.stop(true);
  rmSync(root, { recursive: true });
}
