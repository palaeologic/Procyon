/**
 * How fast live databases answer, with and without indexes, and how long a snapshot of one takes.
 * SQLite needs nothing. For PostgreSQL as well: sh packaging/ci/postgres.sh bun bench/databases.ts
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Reply } from "../contract/explorer.ts";
import type { Policy } from "../contract/release.ts";
import policy from "../release/sequences.json";
import { openLive } from "../server/live.ts";
import { gather } from "../sources/index.ts";
import { clean, KINDS, make } from "../sources/sql/fixture.ts";

const rows = Number(process.argv[2] ?? 1_000_000), RUNS = 9, PEOPLE = 50, ROUNDS = 6;
const series = (count: number) => ({
  sqlite: `(WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${count}) SELECT i FROM n) AS n`, postgres: `generate_series(1, ${count}) AS i`, mysql: "",
});
const tables = (kind: "sqlite" | "postgres" | "mysql") => `
  CREATE TABLE building (id integer PRIMARY KEY, name text NOT NULL); INSERT INTO building VALUES (1, 'Only building');
  CREATE TABLE experiment (id integer PRIMARY KEY, title text NOT NULL); INSERT INTO experiment SELECT i, 'Experiment ' || i FROM ${series(1000)[kind]};
  CREATE TABLE site (id integer PRIMARY KEY, name text NOT NULL, latitude numeric(8,5), longitude numeric(8,5)); INSERT INTO site SELECT i, 'Site ' || i, i % 120 - 60 + 0.25, i % 300 - 150 + 0.5 FROM ${series(300)[kind]};
  CREATE TABLE sample (id integer PRIMARY KEY, name varchar(200) NOT NULL, code varchar(20) NOT NULL UNIQUE, note text, volume numeric(8,2), taken_on date,
    experiment_id integer NOT NULL REFERENCES experiment (id), building_id integer NOT NULL REFERENCES building (id), parent_id integer REFERENCES sample (id), site_id integer REFERENCES site (id));
  INSERT INTO sample SELECT i, CASE WHEN i % 50 = 0 THEN 'Échantillon ' ELSE 'Sample ' END || i, 'S-' || i, 'made up ' || (CAST(i AS bigint) * 7919 % 1000003), i % 1000 / 10.0,
    ${kind === "sqlite" ? "date('2026-01-01', '+' || (i % 365) || ' days')" : "date '2026-01-01' + i % 365"}, i % 1000 + 1, 1, CASE WHEN i > 10 THEN i / 10 END, i % 300 + 1 FROM ${series(rows)[kind]};`;
/** The same as docs/databases.md advises. */
const indexes = {
  sqlite: `CREATE INDEX sample_experiment ON sample (experiment_id); CREATE INDEX sample_building ON sample (building_id); CREATE INDEX sample_parent ON sample (parent_id);
    CREATE INDEX sample_name ON sample (lower(name) COLLATE BINARY, id); ANALYZE;`,
  postgres: `CREATE INDEX ON sample (experiment_id); CREATE INDEX ON sample (building_id); CREATE INDEX ON sample (parent_id);
    CREATE INDEX ON sample (lower(name) COLLATE "C", id);
    CREATE EXTENSION pg_trgm; CREATE INDEX ON sample USING gin (lower(name) gin_trgm_ops, lower(code) gin_trgm_ops);
    CREATE INDEX ON sample (id) WHERE octet_length(name) > char_length(name); CREATE INDEX ON sample (id) WHERE octet_length(code) > char_length(code); ANALYZE;`,
  mysql: "",
};
const site = { by: "record", along: [{ predicate: "Sample_site", direction: "out" }] }, month = { by: "value", predicate: "Sample_taken_on", per: "month" };
const many = { id: "Building-1", predicate: "Sample_building", direction: "in" };
const questions: [string, string, object][] = [
  ["Count every record, for the overview", "catalog", {}],
  ["Count every link, for the definitions", "schema", {}],
  ["List a million records by name", "search", { text: "", type: "Sample" }],
  ["The same, the next page", "search", { text: "", type: "Sample", next: true }],
  ["Search for a part of 280 names", "search", { text: "9999" }],
  ["Search for what isn't there", "search", { text: "zzz" }],
  ["Search for a word in every name", "search", { text: "sample" }],
  ["The same, the next page", "search", { text: "sample", next: true }],
  ["Open a record", "describe", { id: "Sample-77" }],
  ["Count its links", "relationshipCounts", { id: "Experiment-5" }],
  ["Follow 1,000 links", "expand", { id: "Experiment-5", predicate: "Sample_experiment", direction: "in" }],
  ["Follow a million links", "expand", many],
  ["The same, the next page", "expand", { ...many, next: true }],
  ["Ask for a text in an attribute", "pattern", { type: "Sample", where: [{ predicate: "Sample_note", test: "contains", value: "12345" }] }],
  ["Ask for at least 900 links", "pattern", { type: "Experiment", where: [{ predicate: "Sample_experiment", direction: "in", count: 900 }] }],
  ["Ask for records without a link", "pattern", { type: "Sample", where: [{ predicate: "Sample_parent", direction: "in", count: "none" }] }],
  ["Count records per linked record", "totals", { type: "Sample", where: [], by: [site] }],
  ["Average of a number, per month", "totals", { type: "Sample", where: [], of: "Sample_volume", by: [month] }],
  ["The same, per site and month", "totals", { type: "Sample", where: [], of: "Sample_volume", by: [site, month] }],
  ["List what is behind one number", "pattern", { type: "Sample", where: [], within: { by: [site, month], key: [{ item: "Site-7" }, { value: "2026-03" }], of: "Sample_volume" } }],
  ["Show all records on the map", "places", { type: "Sample", where: [] }],
  ["Find a path of up to 4 links", "path", { from: "Sample-77", to: `Sample-${rows - 1}`, hops: 4 }],
];

const one = (most: number) => 1 + Math.floor(Math.random() * most);
/** What people do all day, each time with another record. */
const usual: [string, () => [string, object]][] = [
  ["Open a record", () => ["describe", { id: `Sample-${one(rows)}` }]],
  ["Count its links", () => ["relationshipCounts", { id: `Experiment-${one(1000)}` }]],
  ["Follow its links", () => ["expand", { id: `Experiment-${one(1000)}`, predicate: "Sample_experiment", direction: "in" }]],
  ["Search for a name", () => ["search", { text: `sample ${one(rows)}` }]],
  ["List records by name", () => ["search", { text: "", type: "Sample" }]],
];

const folder = mkdtempSync(join(tmpdir(), "procyon-bench-"));
const print = console.log;
for (const kind of KINDS.filter(kind => kind !== "mysql")) {
  const { address, change } = await make(kind, "bench", tables(kind));
  await change("ANALYZE");
  // What an import and a live view say themselves isn't of interest here.
  console.log = () => {};
  const databases = await openLive([address], { policy: policy as Policy, report: (event, detail) => console.error(event, detail) });
  const { graphs } = await databases.live();
  const ask = async (op: string, input: object) => JSON.parse(await databases.run({ graphs, late: [] }, { kind: "ask", request: { v: 1, op, input } })) as Reply;
  const time = async () => {
    const results: string[] = [];
    for (const [, op, { next, ...input }] of questions as [string, string, { next?: true }][]) {
      const cursor = next && (await ask(op, input)).next;
      const times: number[] = [];
      let reply: Reply | undefined;
      for (let i = 0; i < RUNS; i++) {
        // Forget remembered numbers, so every run does the whole job.
        for (const engine of databases["engines"].values()) engine["recent"].clear();
        const start = performance.now();
        reply = await ask(op, { ...input, ...(cursor ? { cursor } : {}) });
        times.push(performance.now() - start);
      }
      const middle = times.sort((a, b) => a - b)[Math.floor(RUNS / 2)];
      results.push(reply?.data ? `${middle < 10 ? middle.toFixed(1) : middle.toFixed(0)} ms` : reply?.reason ?? "");
    }
    return results;
  };
  const before = await time();
  await change(indexes[kind]);
  const after = await time();
  const waited = new Map(usual.map(([name]) => [name, { times: [] as number[], stopped: 0 }]));
  await Promise.all(Array.from({ length: PEOPLE }, async () => {
    for (let i = 0; i < ROUNDS; i++) for (const [name, make] of usual) {
      const start = performance.now(), { data } = await ask(...make()), found = waited.get(name)!;
      found.times.push(performance.now() - start);
      if (!data) found.stopped++;
    }
  }));
  await databases.close();

  let peak = 0;
  const watch = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, 50);
  Bun.gc(true);
  const start = performance.now(), idle = process.memoryUsage().rss;
  await gather([address], join(folder, "bench.nt"));
  clearInterval(watch);
  console.log = print;
  console.log(`\n${kind}, ${rows.toLocaleString("en-GB")} rows${" ".repeat(18)}primary keys only   with indexes`);
  questions.forEach(([name], i) => console.log(name.padEnd(40), before[i].padStart(17), after[i].padStart(14)));
  console.log(`\n${PEOPLE} people at once, without pauses`.padEnd(41), "half within".padStart(17), "95% within".padStart(14), "stopped".padStart(10));
  for (const [name, { times, stopped }] of waited) {
    const [half, most] = [0.5, 0.95].map(part => times.sort((a, b) => a - b)[Math.floor(times.length * part)].toFixed(0) + " ms");
    console.log(name.padEnd(40), half.padStart(17), most.padStart(14), String(stopped).padStart(10));
  }
  console.log(`\nSnapshot: ${((performance.now() - start) / 1000).toFixed(1)} s, ${(Bun.file(join(folder, "bench.nt")).size / 1e6).toFixed(0)} MB written, at most ${((peak - idle) / 1e6).toFixed(0)} MB of memory more than before`);
}
rmSync(folder, { recursive: true });
await clean();
process.exit(0);
