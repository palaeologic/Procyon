/**
 * SPARQL and GraphQL over HTTP: how long loading takes and how much memory, what ordinary and extreme
 * questions cost, and whether the time of an answer tells a hidden record from an invented one.
 *
 *     bun bench/query.ts [RELEASES] [ROUNDS]
 *
 * RELEASES is the demo's directory, or one made by `python bench/release.py --keep DIR`.
 */
import { readFileSync } from "node:fs";
import { cpus } from "node:os";
import type { GraphFile, Policy } from "../contract/release.ts";
import policy from "../demo/policy.json";
import { application, listen } from "../server/app.ts";
import { Pool } from "../server/pool.ts";
import { ReleaseDirectory } from "../server/releases.ts";
import { Sessions } from "../server/sessions.ts";
import { codeSignIn } from "../server/signin.ts";
import { SparqlPool } from "../server/sparql.ts";
import { compare, HEAD, middle } from "./ranks.ts";

const [directory = ".local/releases", rounds = "4000"] = process.argv.slice(2);
const PORT = 8097, ORIGIN = `http://127.0.0.1:${PORT}`;
const report = (event: string, detail?: string) => console.error(event, detail);
const releases = new ReleaseDirectory(directory, report), { graphs } = await releases.live();
const [all, some] = [graphs.map(({ id }) => id), graphs.filter(({ audience }) => audience !== "extended").map(({ id }) => id)];
const pool = new Pool({ file: name => releases.file(name), policy: policy as Policy, report }), sparql = new SparqlPool({ file: name => releases.rdf(name), policy: policy as Policy, report });
const codes = new Map<string, string>();
const server = listen(application({
  origins: [ORIGIN], signIn: codeSignIn("demo", "urn:bench", ["Reader", "Reviewer"], (person, code) => codes.set(person, code)), releases, pool, sparql, report,
  access: { decide: ({ subject }) => Promise.resolve({ graphs: subject === "Reader" ? some : all, capabilities: ["read", "query"], revision: subject }) },
  sessions: new Sessions(600), assets: new Map(), title: "Bench", isolation: "workers",
}), "127.0.0.1", PORT);

const post = (path: string, body: string, headers: Record<string, string>) => fetch(ORIGIN + path, { method: "POST", body, headers: { origin: ORIGIN, "content-type": "application/json", ...headers } });
async function signIn(person: string) {
  const cookie = (await post("/sign-in", JSON.stringify({ code: codes.get(person) }), {})).headers.get("set-cookie")!.split(";")[0];
  const said = async (response: Response) => `${response.status} ${await response.text()}`;
  return {
    sparql: async (query: string) => said(await post("/sparql", PREFIXES + query, { cookie, "content-type": "application/sparql-query", accept: "text/csv, text/turtle" })),
    graphql: async (query: string) => said(await post("/graphql", JSON.stringify({ query }), { cookie })),
    items: async (iri: string) => said(await post("/items", JSON.stringify({ iris: [iri] }), { cookie })),
  };
}
const PREFIXES = `PREFIX : <https://example.org/procyon/demo/terms#> PREFIX id: <https://example.org/procyon/demo/id/> PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
PREFIX prov: <http://www.w3.org/ns/prov#> PREFIX rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>\n`;
const timed = async (work: () => Promise<string>) => {
  const start = performance.now(), said = await work();
  return { took: performance.now() - start, said };
};
/** On a Mac, `ps` also counts memory that a process has given back already. */
function memory(pid: number): number {
  const read = (...command: string[]) => Bun.spawnSync([...command, String(pid)]).stdout.toString();
  return process.platform === "darwin" ? Number(/Footprint: (\d+) MB/.exec(read("footprint", "-p"))![1]) : Number(read("ps", "-o", "rss=", "-p")) / 1024;
}
/** Asks until the data is loaded. */
const ready = async (ask: () => Promise<string>) => { while ((await ask()).startsWith("503")); };
const say = (title: string, took: number, said: string) => console.log(`${title.padEnd(48)}${took.toFixed(took < 100 ? 1 : 0).padStart(9)} ms   ${said.replace(/\s+/g, " ").slice(0, 70)}`);
const declared = (id: string) => {
  const entry = graphs.find(graph => graph.id === id);
  if (!entry) return [];
  const { terms, labels } = JSON.parse(readFileSync(releases.file(entry.sha256), "utf8")) as GraphFile;
  return terms.slice(0, labels.length);
};

try {
  const reviewer = await signIn("Reviewer"), started = performance.now();
  console.log(`${cpus()[0].model}. ${graphs.reduce((sum, { counts }) => sum + counts.items, 0).toLocaleString("en")} records and terms\n`);
  await ready(() => reviewer.sparql("ASK {}"));
  say("SPARQL: load everything and answer", performance.now() - started, "");
  const [dataset] = sparql["datasets"].values();
  console.log(`${"SPARQL: memory of its process".padEnd(48)}${memory(dataset["child"]!.pid).toFixed(0).padStart(9)} MB`);
  const target = declared("set-a").find(id => id.startsWith("target"))!;
  const questions: [string, () => Promise<string>][] = [
    ["SPARQL: one record", () => reviewer.sparql(`DESCRIBE id:${target}`)],
    ["SPARQL: 20 targets with the most receptors", () => reviewer.sparql("SELECT ?t (COUNT(?r) AS ?n) { ?t a :Target ; :recordedReceptor ?r } GROUP BY ?t ORDER BY DESC(?n) LIMIT 20")],
    ["SPARQL: count all statements", () => reviewer.sparql("SELECT (COUNT(*) AS ?n) { ?s ?p ?o }")],
    ["SPARQL: why one link was calculated", () => reviewer.sparql(`SELECT ?rule { ?f rdf:subject id:${target} ; rdf:predicate :recordedAssociation ; prov:wasGeneratedBy/prov:qualifiedAssociation/prov:hadPlan/rdfs:label ?rule } LIMIT 1`)],
    ["SPARQL: a name in every label", () => reviewer.sparql('SELECT ?s { ?s rdfs:label ?l FILTER(CONTAINS(LCASE(?l), "receptor 77")) } LIMIT 100')],
    ["SPARQL: everything, which is too much", () => reviewer.sparql("SELECT * { ?s ?p ?o . ?o ?q ?r }")],
    ["GraphQL: one record with its links", () => reviewer.graphql(`{ record(id: "${target}") { label ... on Target { status recordedReceptor { total records { label } } } } }`)],
    ["GraphQL: 20 targets with at least 10 receptors", () => reviewer.graphql("{ targets(first: 20, where: { recordedReceptor: { atLeast: 10 } }) { total records { label recordedReceptor(first: 0) { total } } } }")],
    ["GraphQL: search", () => reviewer.graphql('{ records(search: "receptor 77") { total records { label className } } }')],
  ];
  await ready(() => reviewer.graphql("{ records { total } }"));
  for (const [title, ask] of questions) {
    const runs = [];
    for (let i = 0; i < 20; i++) runs.push(await timed(ask));
    say(title, middle(runs.map(({ took }) => took)), runs[0].said);
  }
  const endless = await timed(() => reviewer.sparql(`SELECT (COUNT(*) AS ?n) { ${"abcdefgh".replace(/./g, "?$&1 ?$&2 ?$&3 . ")} }`)), next = await timed(() => reviewer.sparql("ASK {}"));
  say("SPARQL: a query without an end is stopped", endless.took, endless.said);
  say("SPARQL: the next answer after that", next.took, next.said);

  const hidden = declared("set-b").filter(id => !declared("set-a").includes(id));
  if (hidden.length) {
    const reader = await signIn("Reader"), one = (names: string[]) => names[Math.floor(Math.random() * names.length)];
    const invented = hidden.map(id => id.replace(/\d/, "9")), visible = declared("set-a").filter(id => id.startsWith("receptor"));
    for (const first of [() => reader.sparql("ASK {}"), () => reader.graphql("{ records { total } }")]) await ready(first);
    console.log(`\n${Number(rounds).toLocaleString("en")} answers for each side, one at a time, for someone who may see neither\n${HEAD}`);
    const IRI = "https://example.org/procyon/demo/id/";
    const cases: [string, (id: string) => Promise<string>][] = [
      ["SPARQL: one record", id => reader.sparql(`SELECT * { id:${id} ?p ?o }`)], ["SPARQL: links to it", id => reader.sparql(`ASK { ?s ?p id:${id} }`)],
      ["GraphQL: one record", id => reader.graphql(`{ record(id: "${id}") { label } }`)], ["GraphQL: search", id => reader.graphql(`{ records(search: "${id}") { total } }`)],
      ["GraphQL: a condition", id => reader.graphql(`{ targets(where: { recordedReceptor: { record: "${id}" } }) { total } }`)], ["Open an address", id => reader.items(IRI + id)],
    ];
    await compare("Control: a visible record", Number(rounds), () => cases[0][1](one(visible)), () => cases[0][1](one(invented)));
    for (const [title, ask] of cases) await compare(title, Number(rounds), () => ask(one(hidden)), () => ask(one(invented)));
    await compare("SPARQL: a graph by name", Number(rounds), () => reader.sparql("ASK { GRAPH <urn:procyon:graph:set-b:1> { ?s ?p ?o } }"), () => reader.sparql("ASK { GRAPH <urn:procyon:graph:set-z:1> { ?s ?p ?o } }"));
  }
} finally {
  pool.close();
  sparql.close();
  await server.stop(true);
}
