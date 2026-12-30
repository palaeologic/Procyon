/** How long one index takes to build and how fast it answers, without the server around it. */
import { LIMITS, type Request } from "../contract/explorer.ts";
import { Engine } from "../engine/index.ts";
import { openPolicy } from "../engine/fixture.ts";
import { load } from "../engine/load.ts";
import { HUB, synthetic } from "./synthetic.ts";

const [records, links] = [Number(process.argv[2] ?? 500_000), Number(process.argv[3] ?? 1_000_000)];
const files = synthetic(records, links).map(({ entry, file }) => ({ entry, text: JSON.stringify(file) }));
const bytes = files.reduce((sum, { text }) => sum + text.length, 0);
let start = performance.now();
const parsed = files.map(({ entry, text }) => ({ entry, file: JSON.parse(text) }));
const parse = performance.now() - start;
start = performance.now();
const scope = load(parsed, openPolicy);
const index = performance.now() - start;
// An earlier version, with a thousand links less.
const [terms, now] = parsed;
const earlier = load([terms, {
  entry: { ...now.entry, sha256: "earlier", counts: { ...now.entry.counts, facts: now.entry.counts.facts - 1000 } },
  file: { ...now.file, facts: now.file.facts.slice(3000) },
}], openPolicy);
parsed.length = 0;
const facts = scope.graphs.reduce((sum, graph) => sum + graph.counts.facts + graph.counts.values, 0);
console.log(`${records.toLocaleString("en")} records, ${facts.toLocaleString("en")} facts, ${(bytes / 1e6).toFixed(0)} MB on disk`);
console.log(`Load: ${parse.toFixed(0)} ms to parse, ${index.toFixed(0)} ms to index\n`);

const engine = new Engine(scope, "bench", () => [{ scope: earlier, compare: ["a"] }]);
const hub = { id: HUB, predicate: "recorded", direction: "out" } as const;
const far = "e" + String(records - 1).padStart(7, "0");
const cases: [string, Request][] = [
  ["Search, everything", { v: 1, op: "search", input: { text: "" } }],
  ["Search, common word", { v: 1, op: "search", input: { text: "receptor 00" } }],
  ["Search, no match", { v: 1, op: "search", input: { text: "nothing like this" } }],
  ["Counts on a hub", { v: 1, op: "relationshipCounts", input: { id: HUB } }],
  ["Expand 25", { v: 1, op: "expand", input: hub }],
  ["Expand 500", { v: 1, op: "expand", input: { ...hub, limit: LIMITS.maxPage } }],
  ["Expand 500, filtered", { v: 1, op: "expand", input: { ...hub, limit: LIMITS.maxPage, type: "Receptor" } }],
  ["Path, up to 4 links", { v: 1, op: "path", input: { from: HUB, to: far, hops: 4 } }],
  ["Question, one condition", { v: 1, op: "pattern", input: { type: "Target", where: [{ predicate: "recorded", direction: "out", count: 3 }] } }],
  ["Question, nested", { v: 1, op: "pattern", input: { type: "Target", where: [
    { predicate: "recorded", direction: "out", where: [{ predicate: "near", direction: "out" }] },
    { predicate: "status", test: "is", value: "recorded" }] } }],
  ["Schema", { v: 1, op: "schema", input: {} }],
  ["Compare every record", { v: 1, op: "changes", input: {} }],
];
console.log("Operation                    first      p50      p95   result");
for (const [name, request] of cases) {
  const times: number[] = [];
  let reply = engine.answer(request);
  for (let i = 0; i < 20; i++) {
    // Forget remembered results, so every run does the whole job.
    engine["recent"].clear();
    const from = performance.now();
    reply = engine.answer(request);
    times.push(performance.now() - from);
  }
  const [first] = times;
  times.sort((a, b) => a - b);
  const show = (n: number) => n.toFixed(2).padStart(8);
  console.log(`${name.padEnd(24)} ${show(first)} ${show(times[10])} ${show(times[18])}   ${reply.reason ?? "complete"}, ${reply.returned} of ${reply.total ?? "?"}`);
}
