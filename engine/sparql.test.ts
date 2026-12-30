import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Policy } from "../contract/release.ts";
import { digest } from "./digest.ts";
import { EXTENDED, openPolicy, severalSources, STANDARD, twoAudiences, type Fixture } from "./fixture.ts";
import { readable } from "./readable.ts";
import { MOST, SparqlEngine, type Answer } from "./sparql.ts";

const HIDDEN = ["secret", "Receptor 99", "Hidden status", "graph:b", "b@1"];
const folder = mkdtempSync(join(tmpdir(), "procyon-test-"));
afterAll(() => rmSync(folder, { recursive: true }));

const path = (sha256: string) => join(folder, sha256 + ".nq");
function open(fixture: Fixture, granted = STANDARD, policy = openPolicy) {
  for (const [sha256, text] of fixture.rdf) writeFileSync(path(sha256), text);
  return new SparqlEngine(readable(fixture.manifest, granted), path, policy);
}
const PREFIXES = `PREFIX : <https://example.org/terms#> PREFIX id: <https://example.org/id/>
PREFIX rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#> PREFIX prov: <http://www.w3.org/ns/prov#>\n`;
const ask = (engine: SparqlEngine, query: string, accept = "text/csv", graphs: { from?: string[]; named?: string[] } = {}) =>
  engine.ask({ query: PREFIXES + query, accept, from: [], named: [], ...graphs });
const rows = (answer: Answer) => {
  if ("problem" in answer) throw new Error(answer.problem);
  return answer.body.trim().split("\r\n").slice(1).sort();
};
const problem = (answer: Answer) => "problem" in answer ? answer.problem : undefined;

const reader = open(twoAudiences());
ask(reader, "SELECT * { GRAPH ?g { ?s ?p ?o } }");
// Looked at before anything else is opened, because all engines of one process share this memory.
const inMemory = [...HIDDEN, "Receptor 10"].filter(text => Buffer.from(reader["memory"].buffer).includes(text));
test("memory never holds anything from a graph this reader may not see", () => expect(inMemory).toEqual(["Receptor 10"]));

describe("a query", () => {
  const reviewer = open(twoAudiences(), EXTENDED);

  test("covers all graphs together, and counts what two of them say once", () => {
    expect(rows(ask(reader, "SELECT ?label { id:t1 :recorded/rdfs:label ?label }"))).toEqual(["Receptor 1", "Receptor 10", "Receptor 2"]);
    expect(rows(ask(reviewer, "SELECT ?label { id:t1 :recorded/rdfs:label ?label }"))).toEqual(["Receptor 1", "Receptor 10", "Receptor 2", "Receptor 99"]);
    expect(rows(ask(reviewer, "SELECT (COUNT(*) AS ?n) { id:t1 a :Target }"))).toEqual(["1"]);
    expect(rows(ask(reviewer, "SELECT (COUNT(*) AS ?n) { GRAPH ?g { id:t1 a :Target } }"))).toEqual(["2"]);
  });

  test("sees each statement once, whichever graphs make it", () => {
    const count = (engine: SparqlEngine, where: string) => Number(rows(ask(engine, `SELECT (COUNT(*) AS ?n) { ${where} }`))[0]);
    const several = open(severalSources(), ["terms", "cells", "lab", "joint"]);
    for (const engine of [reader, reviewer, several]) {
      const all = count(engine, "GRAPH ?g { ?s ?p ?o }"), distinct = count(engine, "SELECT DISTINCT ?s ?p ?o { GRAPH ?g { ?s ?p ?o } }");
      expect(count(engine, "?s ?p ?o")).toBe(distinct);
      expect(all > distinct).toBe(engine !== reader);
    }
  });

  test("tells recorded from calculated facts by their graph, and follows a proof", () => {
    expect(rows(ask(reader, "SELECT DISTINCT ?g { GRAPH ?g { ?s :associated|:recorded ?o } }"))).toEqual(["urn:procyon:graph:a-calculated:1", "urn:procyon:graph:a:1"]);
    expect(rows(ask(reader, `SELECT ?premise { ?statement rdf:subject id:t1 ; rdf:predicate :associated ; rdf:object id:r1 ; prov:wasGeneratedBy/prov:used ?premise }`)))
      .toEqual(["urn:procyon:statement:a@1:t1:recorded:r1", "urn:procyon:statement:terms@1:recorded:rdfs_subPropertyOf:associated"]);
  });

  test("can choose its graphs, in the query or through the protocol", () => {
    const [one, other] = ["urn:procyon:graph:a:1", "urn:procyon:graph:a-calculated:1"];
    const everything = "{ ?s :associated|:recorded ?o }";
    for (const engine of [reader, reviewer]) {
      expect(rows(ask(engine, `SELECT ?o FROM <${other}> ${everything}`))).toHaveLength(2);
      expect(rows(ask(engine, `SELECT ?o ${everything}`, "text/csv", { from: [other] }))).toHaveLength(2);
      expect(rows(ask(engine, `SELECT ?o FROM NAMED <${one}> ${everything}`))).toEqual([]);
      expect(rows(ask(engine, `SELECT ?o FROM NAMED <${one}> { GRAPH ?g ${everything} }`))).toHaveLength(4);
      expect(rows(ask(engine, `SELECT ?o { GRAPH ?g ${everything} }`, "text/csv", { named: [one] }))).toHaveLength(4);
    }
    expect(problem(ask(reader, `SELECT ?o FROM <${one}> FROM <${other}> ${everything}`))).toStartWith("FROM can name one graph");
    expect(problem(ask(reader, `SELECT ?o ${everything}`, "text/csv", { from: [one, other] }))).toStartWith("FROM can name one graph");
  });

  test("is answered in the format the client asks for", () => {
    const type = (query: string, accept: string) => {
      const answer = ask(reader, query, accept);
      return "type" in answer ? answer.type : answer.status;
    };
    const [json, xml] = ["application/sparql-results+json", "application/sparql-results+xml"];
    for (const [accept, expected] of [["", json], ["*/*", json], ["application/json", json], ["text/csv", "text/csv"], ["text/tab-separated-values", "text/tab-separated-values"],
      ["application/xml;q=0.9, text/csv;q=0.2", xml], ["image/png, */*;q=0.1", json], ["text/turtle", 406], ["text/csv;q=0", 406]] as const) {
      expect(type("SELECT ?s { ?s a :Target }", accept)).toBe(expected);
      expect(type("ASK { ?s a :Target }", accept)).toBe(expected);
    }
    for (const query of ["DESCRIBE id:t1", "CONSTRUCT { ?s a :Seen } { ?s a :Target }"]) {
      expect([type(query, ""), type(query, "application/n-triples"), type(query, "text/csv")]).toEqual(["text/turtle", "application/n-triples", 406]);
    }
  });
});

describe("what a reader may not see", () => {
  /** One query for every place where a name could be tried out. */
  const queries = (id: string) => [
    `SELECT * { GRAPH <urn:procyon:graph:${id}:1> { ?s ?p ?o } }`, `SELECT * FROM <urn:procyon:graph:${id}:1> { ?s ?p ?o }`,
    `SELECT * FROM NAMED <urn:procyon:graph:${id}:1> { GRAPH ?g { ?s ?p ?o } }`, `ASK { GRAPH <urn:procyon:graph:${id}:1> {} }`,
    `ASK { id:${id} ?p ?o }`, `ASK { ?s ?p id:${id} }`, `DESCRIBE id:${id}`, `CONSTRUCT { ?s ?p id:${id} } { ?s ?p id:${id} }`,
    `SELECT * { id:t1 (:recorded|^:recorded)* ?x FILTER(?x = id:${id}) }`, `SELECT (COUNT(*) AS ?n) { ?s ?p ?o FILTER(CONTAINS(STR(?o), "${id}")) }`,
    `SELECT ?x { BIND(EXISTS { id:${id} ?p ?o } AS ?x) }`, `SELECT ?s { ?s rdfs:label "${id}" }`, `SELECT ?s { id:${id} rdfs:label ?s . } ORDER BY ?missing`,
    `SELECT * { ?s ?p id:${id} `, `SELECT * { ?s ${id}:p ?o }`, `SELECT (<https://example.org/${id}>(1) AS ?x) {}`,
  ];
  const strip = (answer: Answer, id: string) => JSON.stringify(answer).replaceAll(id, "…");

  test("gives the same answer as something that was never there", () => {
    const invented = queries("ghost1");
    queries("secret").forEach((query, i) => {
      expect(strip(ask(reader, query, "*/*"), "secret")).toBe(strip(ask(reader, invented[i], "*/*"), "ghost1"));
    });
    for (const name of ["b", "b-calculated"]) {
      queries(name).slice(0, 4).forEach((query, i) => expect(ask(reader, query, "*/*")).toEqual(ask(reader, invented[i], "*/*")));
    }
    const named = (id: string) => ["from", "named"].map(where =>
      ask(reader, "SELECT * { { ?s ?p ?o } UNION { GRAPH ?g { ?s ?p ?o } } }", "*/*", { [where]: [`urn:procyon:graph:${id}:1`] }));
    expect(named("b")).toEqual(named("ghost1"));
    const iris = ["https://example.org/id/t1", "https://example.org/id/secret", "https://example.org/id/ghost1", "https://example.org/terms#Target", "not an address", ""];
    expect(reader.known(iris)).toEqual([iris[0], iris[3]]);
  });

  test("takes with it what follows from it together with something visible", () => {
    const everything = "SELECT * { GRAPH ?g { ?s ?p ?o } } ORDER BY ?g ?s ?p ?o";
    const alone = severalSources(drafts => { drafts.splice(0, 4, drafts[0], drafts[2]); });
    expect(rows(ask(open(severalSources(), ["terms", "lab", "joint"]), everything))).toEqual(rows(ask(open(alone, ["terms", "lab"]), everything)));
  });

  test("changes nothing when it changes", () => {
    const changed = open(twoAudiences(drafts => {
      drafts[3].items!.extra = { label: "Another hidden one", type: "Receptor" };
      drafts[3].facts!.push(["t1", "recorded", "extra"]);
    }));
    const everything = "SELECT * { GRAPH ?g { ?s ?p ?o } } ORDER BY ?g ?s ?p ?o";
    expect(ask(changed, everything)).toEqual(ask(reader, everything));
    for (const text of HIDDEN) expect(JSON.stringify(ask(reader, everything))).not.toContain(text);
  });
});

describe("Procyon only reads", () => {
  test("every kind of update is refused, and changes nothing", () => {
    const before = ask(reader, "SELECT (COUNT(*) AS ?n) { ?s ?p ?o }");
    for (const update of ["INSERT DATA { id:t1 a :Seen }", "DELETE DATA { id:t1 a :Target }", "DELETE { ?s ?p ?o } INSERT { ?s a ?o } WHERE { ?s ?p ?o }", "DELETE WHERE { ?s ?p ?o }",
      "WITH <urn:x> DELETE { ?s ?p ?o } WHERE { ?s ?p ?o }", "LOAD <https://example.org/data.ttl>", "LOAD SILENT <file:///etc/hosts> INTO GRAPH <urn:x>",
      "CLEAR ALL", "DROP ALL", "CREATE GRAPH <urn:x>", "COPY <urn:x> TO <urn:y>", "MOVE <urn:x> TO <urn:y>", "ADD <urn:x> TO <urn:y>", "insert data { id:t1 a :Seen }"]) {
      expect(problem(ask(reader, update))).toBe("Procyon is for reading. Change the data where it lives.");
    }
    expect(problem(ask(reader, "SELECT * { ?s ?p ?o }; DROP ALL"))).toStartWith("The query can't be understood from ");
    expect(ask(reader, "SELECT (COUNT(*) AS ?n) { ?s ?p ?o }")).toEqual(before);
  });

  test("no query reaches another computer", () => {
    let calls = 0;
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => { calls++; return new Response("{}"); } });
    try {
      for (const silent of ["", "SILENT "]) for (const place of [`<${server.url}>`, "?s"]) {
        const query = `SELECT * { ?s ?p ?o . SERVICE ${silent}${place} { ?a ?b ?c } }`;
        expect(problem(ask(reader, query))).toBe("SERVICE would ask another computer, which Procyon never does. Leave that part out.");
        // The engine itself can't do it either, whatever Procyon makes of the words.
        try { reader["store"].query(PREFIXES + query); } catch { /* It says so, or finds nothing. */ }
      }
    } finally {
      server.stop(true);
    }
    expect(calls).toBe(0);
    // It could only do what it is handed, and nothing here opens a connection or a file.
    const module = new WebAssembly.Module(readFileSync("node_modules/oxigraph/web_bg.wasm"));
    const handed = WebAssembly.Module.imports(module).map(({ name }) => name.replace(/_[0-9a-f]{16}$/, ""));
    expect(handed.filter(name => /fetch|request|socket|xhr|url|open|file|import|eval/i.test(name))).toEqual([]);
  });

  test("words that only look like that are fine", () => {
    for (const query of ["SELECT * { ?s <urn:service> \"SERVICE\" } # SERVICE <urn:x> {}", "PREFIX service: <urn:> SELECT ?insert { ?insert service:load \"\"\"DROP \"ALL\" {\"\"\"@from }",
      "SELECT ?LIMIT { ?LIMIT :limit '''it's a FROM''' }", "ASK { ?s :from ?o }"]) expect(problem(ask(reader, query))).toBeUndefined();
  });
});

describe("a mistake", () => {
  const said = (query: string) => {
    const answer = reader.ask({ query, accept: "", from: [], named: [] });
    return "problem" in answer ? [answer.problem, answer.line, answer.column] : [];
  };

  test("is explained with its line and column", () => {
    expect(said("SELECT *\nWHERE {\n  ?s rdfs:label ?label .\n}")).toEqual(["The prefix of rdfs:label isn't declared. Add a PREFIX line for it at the top.", 3, 6]);
    expect(said("SELECT *\r\nWHERE {\r\n  ?s <label> ?label\r\n}")).toEqual(["<label> isn't a complete address, such as <https://example.org/a>.", 3, 6]);
    expect(said("SELCT * { ?s ?p ?o }")).toEqual(["The query can't be understood from SELCT on.", 1, 1]);
    expect(said("SELECT * {\n  ?s ?p ?o\n  FILTR(?s = 1)\n}")).toEqual(["The query can't be understood from FILTR on.", 3, 3]);
    expect(said("SELECT * { ?s ?p ?o } ORDER ?s")).toEqual(["The query can't be understood from ?s on.", 1, 29]);
    expect(said("SELECT * { ?s <urn:p> name }")).toEqual(["The query can't be understood from name on.", 1, 23]);
  });

  test("is explained without a place when it concerns the whole query", () => {
    expect(said("SELECT * { ?s ?p ?o")[0]).toBe("The query ends too early. A bracket or a quotation mark may be missing.");
    expect(said("SELECT * { ?s ?p \"o }")[0]).toBe("The query ends too early. A bracket or a quotation mark may be missing.");
    expect(said("SELECT ?s (COUNT(?o) AS ?n) { ?s ?p ?o }")[0]).toBe("SELECT names a variable that is missing from GROUP BY, or that nothing in the query sets.");
    expect(said("SELECT (<https://example.org/f>(1) AS ?x) {}")[0]).toBe("The custom function <https://example.org/f> is not supported.");
  });
});

describe("a very large result", () => {
  const numbers = (name: string) => `VALUES ?${name} { ${Array.from({ length: 400 }, (_, i) => i).join(" ")} }`;
  const formats = ["application/sparql-results+json", "application/sparql-results+xml", "text/csv", "text/tab-separated-values"];

  test("is refused as a whole instead of being cut", () => {
    const many = `{ ${numbers("a")} ${numbers("b")} }`;
    for (const [format, end] of [...formats.map(one => [one, ""]), ...[" # LIMIT 5", " VALUES ?c { 1 }", " OFFSET 5", " LIMIT 100001"].map(one => ["text/csv", one])]) {
      expect(problem(ask(reader, `SELECT * ${many}${end}`, format))).toBe("The result has more than 100,000 rows. Add LIMIT to get the first ones, or narrow the question down.");
    }
    expect(rows(ask(reader, `SELECT * ${many} LIMIT ${MOST.rows}`))).toHaveLength(MOST.rows);
    expect(rows(ask(reader, `SELECT ?a (COUNT(*) AS ?n) ${many} GROUP BY ?a`))).toHaveLength(400);
    const long = `{ ${numbers("a")} ${numbers("b")} BIND(id:t1 AS ?s) BIND(CONCAT(STR(?a), "/", STR(?b), "${" long".repeat(200)}") AS ?long) }`;
    for (const query of [`SELECT ?long ${long} LIMIT 40000`, `CONSTRUCT { ?s :status ?long } ${long}`]) {
      expect(problem(ask(reader, query, "*/*"))).toBe("The result is larger than 32 MB. Ask for less at a time, for example with LIMIT.");
    }
  });

  test("is measured in rows, whatever its texts look like", () => {
    const awkward = `SELECT ?t { VALUES ?t { "a\\nb" "a\\r\\nb" "\\"" "\\"\\n\\"" "<result>" "},{" } }`;
    for (const format of formats) expect(problem(ask(reader, awkward, format))).toBeUndefined();
    const almost = `SELECT ?a ?t { ${numbers("a")} ${numbers("b")} BIND("\\"\\n<result>\\r\\n" AS ?t) } LIMIT ${MOST.rows}`;
    for (const format of formats) expect(problem(ask(reader, almost, format))).toBeUndefined();
  });
});

describe("released RDF is refused", () => {
  const refuse = (change: (text: string) => string, policy: Partial<Policy["prohibited"]> = {}) => {
    const fixture = twoAudiences();
    const entry = fixture.manifest.graphs.find(({ id }) => id === "a")!;
    const text = change(fixture.rdf.get(entry.rdf)!);
    fixture.rdf.set(entry.rdf = digest(text), text);
    try {
      open(fixture, STANDARD, { v: 1, prohibited: { predicates: [], patterns: [], ...policy } });
    } catch (error) {
      return (error as Error).message;
    }
  };

  test("when it isn't what the release names", () => {
    expect(refuse(text => text)).toBeUndefined();
    const fixture = twoAudiences();
    const { rdf } = fixture.manifest.graphs[1];
    fixture.rdf.set(rdf, fixture.rdf.get(rdf)!.replace("Target 1", "Target 9"));
    expect(() => open(fixture)).toThrow("a: its RDF doesn't match its digest");
    fixture.rdf.set(rdf, "");
    expect(() => open(fixture)).toThrow("a: its RDF doesn't match its digest");
    expect(refuse(text => text.slice(0, -5))).toBe("a: its RDF doesn't match its digest");
    expect(refuse(text => text.replace(" .\n", " ,\n"))).toBe("a: its RDF holds statements of another graph");
  });

  test("when a statement is in another graph", () => {
    expect(refuse(text => text.replace("<urn:procyon:graph:a:1>", "<urn:procyon:graph:b:1>"))).toBe("a: its RDF holds statements of another graph");
    expect(refuse(text => text.replace(" <urn:procyon:graph:a:1>", ""))).toBe("a: its RDF holds statements of another graph");
  });

  test("when it holds content the policy forbids, wherever that is, and the message never quotes it", () => {
    for (const pattern of ["^Émile", "T-00\\d$", "Archived", "No allele", "^https://example.org/id/plain$"]) {
      expect(refuse(text => text, { patterns: [pattern] })).toBe("a: its RDF contains prohibited text");
    }
    expect(refuse(text => text.replace("Archived", "a \\\"b\\nc"), { patterns: ["^a \"b\\nc$"] })).toBe("a: its RDF contains prohibited text");
    expect(refuse(text => text, { predicates: ["https://example.org/terms#status"] })).toBe("a: its RDF uses a prohibited predicate");
    // Names that Procyon makes itself are digests and identifiers, which could match by chance.
    expect(refuse(text => text, { patterns: ["urn:procyon"] })).toBeUndefined();
  });
});
