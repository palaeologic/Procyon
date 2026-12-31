/** SPARQL and GraphQL over HTTP, as the app and as programs ask: who gets an answer, and what nobody ever gets. */
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import type { AccessCatalog, Example, ProgramToken, Session } from "../contract/session.ts";
import { twoAudiences } from "../engine/fixture.ts";
import { resolve, type AccessProvider } from "../server/access.ts";
import { clean, Directory, ORIGIN, people, server, type Setup } from "./setup.ts";

afterEach(() => { setSystemTime(); clean(); });

const able: AccessCatalog = { ...people, roles: { ...people.roles, scientist: [...people.roles.scientist, "query"] } };
type Headers = Record<string, string>;

function start(setup: Setup = {}) {
  const all = server({ access: { decide: who => Promise.resolve(resolve(able, who)) }, ...setup });
  const post = (path: string, type: string, body: BodyInit, headers: Headers, signal?: AbortSignal) =>
    all.send(path, { method: "POST", body, signal, headers: { "content-type": type, ...headers } });
  /** Both languages, asked by whoever these headers belong to. */
  const asker = (headers: Headers) => ({
    headers,
    sparql: (query: string, accept = "text/csv", signal?: AbortSignal) => post("/sparql", "application/sparql-query", query, { ...headers, accept }, signal),
    graphql: (query: string, more: object = {}) => post("/graphql", "application/json", JSON.stringify({ query, ...more }), headers),
  });
  /** Someone in the app. `program` makes a token and asks with that and nothing else. */
  async function signIn(person: string) {
    const reader = await all.signIn(person);
    const token = async () => await (await reader.call("/token")).json() as ProgramToken;
    return { ...reader, ...asker({ cookie: reader.cookie, origin: ORIGIN }), token, program: async () => asker({ authorization: "Bearer " + (await token()).token }) };
  }
  return { ...all, post, asker, signIn };
}
/** Access that can be changed while the server runs. */
function switchable() {
  const state = { catalog: able, calls: 0, onCall: () => {} };
  const access: AccessProvider = { decide: who => {
    state.calls++;
    state.onCall();
    return Promise.resolve(resolve(state.catalog, who));
  } };
  return { state, access };
}

const RECORDS = `SELECT ?label { ?s <http://www.w3.org/2000/01/rdf-schema#label> ?label FILTER(STRSTARTS(STR(?s), "https://example.org/id/")) } ORDER BY ?label`;
const EVERYTHING = "SELECT * { GRAPH ?g { ?s ?p ?o } }";
/** Counts combinations one by one, for days. */
const ENDLESS = `SELECT (COUNT(*) AS ?n) { ${"abcdefgh".replace(/./g, "?$&1 ?$&2 ?$&3 . ")} }`;
/** Words that only the second audience may ever see. */
const HIDDEN = ["secret", "Receptor 99", "Hidden status", "graph:b", "b@1", "b-calculated", "extended"];

const text = async (response: Response | Promise<Response>) => [(await response).status, await (await response).text()] as const;
const rows = async (response: Promise<Response>) => (await (await response).text()).trim().split("\r\n").slice(1);
const total = async (response: Promise<Response>) => (await (await response).json() as { data: { records: { total: number } } }).data.records.total;
const TOTAL = "{ records { total } }";

describe("asking", () => {
  test("works in the app and in a program, and tells which data it is about", async () => {
    const reader = await start().signIn("Reader");
    for (const { sparql, graphql } of [reader, await reader.program()]) {
      expect(await rows(sparql(RECORDS))).toEqual(["Receptor 1", "Receptor 10", "Receptor 2", "Target 1", "Target 2", "Émile–Unclassified"]);
      const [one, other] = [await sparql("ASK {}", "*/*"), await graphql("query A { records { total } } query B($n: Int!) { targets(first: $n) { records { label } } }", { operationName: "B", variables: { n: 1 } })];
      expect(await one.json()).toEqual({ head: {}, boolean: true });
      expect(one.headers.get("content-type")).toBe("application/sparql-results+json");
      const { data, extensions } = await other.json() as { data: unknown; extensions: { snapshot: string } };
      expect(data).toEqual({ targets: { records: [{ label: "Target 1" }] } });
      expect(one.headers.get("procyon-snapshot")).toBe(extensions.snapshot);
      for (const response of [one, other]) expect(response.headers.get("cache-control")).toBe("no-store");
    }
  });

  test("follows the protocol of each language", async () => {
    const { post, signIn } = start();
    const { headers } = await signIn("Reader"), form = "application/x-www-form-urlencoded";
    const said = async (path: string, type: string, body: string, accept = "text/csv") => {
      const response = await post(path, type, body, { ...headers, accept });
      return `${response.status} ${response.headers.get("content-type")} ${(await response.text()).trim().replaceAll("\r\n", "|")}`;
    };
    const query = "SELECT ?o { <https://example.org/id/t1> <https://example.org/terms#associated> ?o } ORDER BY ?o", found = "o|https://example.org/id/r1|https://example.org/id/r2";
    expect(await said("/sparql", form + "; charset=UTF-8", new URLSearchParams({ query }).toString())).toBe(`200 text/csv; charset=utf-8 ${found}`);
    expect(await said("/sparql", form, new URLSearchParams({ query, "default-graph-uri": "urn:procyon:graph:a-calculated:1" }).toString())).toBe(`200 text/csv; charset=utf-8 ${found}`);
    expect(await said("/sparql", form, new URLSearchParams({ query, "default-graph-uri": "urn:procyon:graph:a:1" }).toString())).toBe("200 text/csv; charset=utf-8 o");
    expect(await said("/sparql", "application/sparql-query", "DESCRIBE <https://example.org/id/plain>", "application/n-triples")).toStartWith("200 application/n-triples <https://example.org/id/plain> ");
    expect(await said("/sparql", "application/sparql-query", "ASK {}", "image/png")).toStartWith("406 application/json {\"error\":\"This query can be answered as application/sparql-results+json");
    // With the newer media type a refused question has a status of its own. Older tools expect 200 and look inside.
    const type = "application/graphql-response+json";
    expect(await said("/graphql", "application/json; charset=utf-8", JSON.stringify({ query: TOTAL, variables: null, operationName: null, extensions: {} }), type)).toStartWith(`200 ${type} {"data":{"records":{"total":6}}`);
    expect(await said("/graphql", "application/json", '{"query":"{ nothing }"}', type)).toStartWith(`400 ${type} {"errors":[{"message":"Cannot query field \\"nothing\\" on type \\"Query\\".","locations":[{"line":1,"column":3}]`);
    expect(await said("/graphql", "application/json", '{"query":"{ nothing }"}', "application/json")).toStartWith('200 application/json {"errors":[');
  });

  test("says what is wrong with a question, and where", async () => {
    const { post, signIn } = start();
    const reader = await signIn("Reader"), { headers } = reader;
    expect(await (await reader.sparql("SELECT ?s {\n  ?s a ?type\n  FILTER(?type = )\n}")).json()).toMatchObject({ line: 3, column: 18 });
    const said = async (path: string, type: string, body: BodyInit) => {
      const response = await post(path, type, body, headers), answer = await response.json() as { error?: string; errors?: { message: string }[] };
      return `${response.status} ${answer.error ?? answer.errors![0].message}`;
    };
    const [form, broken] = ["application/x-www-form-urlencoded", new Uint8Array([0xff, 0xfe])];
    expect(await said("/sparql", "text/plain", "ASK {}")).toStartWith("415 Send the query as application/sparql-query");
    expect(await said("/sparql", form, "")).toStartWith("400 The form needs one field called `query`");
    expect(await said("/sparql", form, "query=ASK%7B%7D&query=ASK%7B%7D")).toStartWith("400 The form needs one field called `query`");
    expect(await said("/sparql", "application/sparql-query", broken)).toBe("400 The question isn't valid UTF-8.");
    expect(await said("/graphql", "text/plain", "{}")).toStartWith("415 Send the question as application/json");
    for (const body of ["", "{", "[]", "null", "{}", '{"query":1}', '{"query":"{ records { total } }","variables":[1]}', '{"query":"{ records { total } }","operationName":1}']) {
      expect(await said("/graphql", "application/json", body)).toStartWith("400 Send a JSON object with `query`");
    }
    for (const [path, type] of [["/sparql", "application/sparql-query"], ["/graphql", "application/json"]]) {
      expect(await said(path, type, " ".repeat(65 * 1024))).toBe("413 A question can be up to 64 KB long.");
    }
  });
});

describe("neither endpoint is there", () => {
  const PATHS = ["/sparql", "/graphql", "/token", "/examples", "/items"];

  test("for someone without the capability, or on a server that offers no queries", async () => {
    for (const setup of [{ access: { decide: (who: { issuer: string; subject: string }) => Promise.resolve(resolve(people, who)) } }, { options: { sparql: undefined } }]) {
      const reader = await start(setup).signIn("Reader");
      expect((await (await reader.call("/session")).json() as Session).capabilities).not.toContain("query");
      const nowhere = await text(reader.call("/nowhere", { query: "{ records { total } }", iris: [] }));
      expect(nowhere[0]).toBe(404);
      for (const path of PATHS) expect(await text(reader.call(path, { query: "{ records { total } }", iris: [] }))).toEqual(nowhere);
    }
  });

  test("for someone without any data, or on a server that is dedicated to others", async () => {
    for (const [person, options] of [["Visitor", {}], ["Reader", { isolation: "dedicated" }]] as const) {
      const { call } = await start({ options }).signIn(person);
      for (const path of PATHS) expect((await call(path, { query: "{ records { total } }", iris: [] })).status).toBe(404);
    }
  });

  test("for other sites, and never with the question in the address", async () => {
    const { send, post, signIn } = start();
    const reader = await signIn("Reader"), { cookie } = reader, { headers } = await reader.program();
    for (const from of [{}, { origin: "https://example.org" }, { origin: "null" }] as Headers[]) {
      expect((await post("/sparql", "application/sparql-query", "ASK {}", { cookie, ...from })).status).toBe(404);
      expect((await post("/graphql", "application/json", JSON.stringify({ query: TOTAL }), { cookie, ...from })).status).toBe(404);
    }
    for (const [path, name] of [["/sparql", "ASK {}"], ["/graphql", TOTAL]]) {
      const address = `${path}?${new URLSearchParams({ query: name })}`;
      expect((await send(address, { cookie })).status).toBe(404);
      const [byGet, byPost] = [await send(address, { headers }), await send(address, { method: "POST", headers })];
      for (const response of [byGet, byPost]) {
        expect([response.status, response.headers.get("allow")]).toEqual([405, "POST"]);
        expect(await response.text()).toContain("Send the question in the body of a POST request");
      }
      // A browser asks first before it sends a token to another site, and gets no permission.
      const asked = await send(path, { method: "OPTIONS", headers: { origin: "https://example.org", "access-control-request-method": "POST", "access-control-request-headers": "authorization" } });
      expect([asked.status, asked.headers.get("access-control-allow-origin")]).toEqual([404, null]);
    }
    expect((await post("/sparql", "application/sparql-query", "ASK {}", { ...headers, host: "example.org" })).status).toBe(404);
  });
});

test("nothing can be changed or fetched from elsewhere", async () => {
  let visits = 0;
  const elsewhere = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => { visits++; return new Response("<a> <b> <c> .", { headers: { "content-type": "text/turtle" } }); } });
  try {
    const { post, signIn } = start();
    const { headers, sparql, graphql } = await signIn("Reader"), address = elsewhere.url.href;
    const before = await text(sparql(EVERYTHING)), reading = "Procyon is for reading. Change the data where it lives.";
    for (const update of ["INSERT DATA { <urn:x> <urn:y> <urn:z> }", "DELETE WHERE { ?s ?p ?o }", "CLEAR ALL", "DROP ALL", `LOAD <${address}>`, `LOAD SILENT <${address}> INTO GRAPH <urn:x>`]) {
      expect(await text(sparql(update))).toEqual([400, JSON.stringify({ error: reading })]);
      expect((await post("/sparql", "application/sparql-update", update, headers)).status).toBe(400);
      expect((await post("/sparql", "application/x-www-form-urlencoded", new URLSearchParams({ update }).toString(), headers)).status).toBe(400);
    }
    for (const query of [`SELECT * { SERVICE <${address}> { ?s ?p ?o } }`, `SELECT * { SERVICE SILENT <${address}> { ?s ?p ?o } }`]) {
      expect((await text(sparql(query)))[1]).toContain("SERVICE would ask another computer");
    }
    expect(await rows(sparql(`SELECT * FROM <${address}> { ?s ?p ?o }`))).toEqual([]);
    for (const operation of ["mutation { remove }", "subscription { records { total } }"]) {
      expect(await text(graphql(operation))).toEqual([200, JSON.stringify({ errors: [{ message: reading }] })]);
    }
    expect(await text(sparql(EVERYTHING))).toEqual(before);
    expect(visits).toBe(0);
  } finally {
    await elsewhere.stop(true);
  }
});

describe("a token", () => {
  test("opens these two endpoints and nothing else", async () => {
    const { send, post, signIn } = start();
    const reader = await signIn("Reader"), { token } = await reader.token(), headers = { authorization: "Bearer " + token };
    expect(token).toMatch(/^[\w-]{43}$/);
    for (const path of ["/session", "/rpc", "/token", "/examples", "/items", "/views/list", "/views/save", "/views/open", "/views/remove", "/sign-out"]) {
      expect((await post(path, "application/json", "{}", headers)).status).toBe(404);
      const fromHere = await post(path, "application/json", "{}", { ...headers, origin: ORIGIN });
      expect(fromHere.status).toBe(path === "/sign-out" ? 204 : 401);
    }
    expect((await send("/", { headers })).status).toBe(200);
    expect((await post("/sparql", "application/sparql-query", "ASK {}", headers)).status).toBe(200);
  });

  test("is never a session, and a session is never a token", async () => {
    const { post, signIn } = start();
    const reader = await signIn("Reader"), { token } = await reader.token(), [name, session] = reader.cookie.split("=");
    const ask = (headers: Headers) => post("/sparql", "application/sparql-query", "ASK {}", headers);
    expect((await ask({ authorization: "Bearer " + session })).status).toBe(401);
    expect((await ask({ cookie: `${name}=${token}`, origin: ORIGIN })).status).toBe(401);
    // Whoever sends a token is asking as its owner, or as nobody. A cookie beside it doesn't help.
    expect((await ask({ authorization: "Bearer invented", cookie: reader.cookie, origin: ORIGIN })).status).toBe(401);
    // Another kind of sign-in, such as one that a proxy adds, isn't a token.
    expect((await ask({ authorization: "Basic eDp5", cookie: reader.cookie, origin: ORIGIN })).status).toBe(200);
  });

  test("that is invented, empty, ended or no longer allowed gets one and the same answer", async () => {
    const { state, access } = switchable();
    const { post, signIn, asker } = start({ access });
    const reader = await signIn("Reader"), program = await reader.program();
    expect((await program.sparql("ASK {}")).status).toBe(200);
    const invented = await post("/sparql", "application/sparql-query", "ASK {}", { authorization: "Bearer " + "x".repeat(43) });
    expect([invented.status, invented.headers.get("www-authenticate")]).toEqual([401, "Bearer"]);
    const expected = [401, await invented.text()] as const;
    expect(expected[1]).toContain("Create a new one in Procyon");
    for (const authorization of ["Bearer", "Bearer ", "bearer x", "Bearer x y"]) expect(await text(asker({ authorization }).sparql("ASK {}"))).toEqual(expected);
    state.catalog = people;
    expect(await text(program.sparql("ASK {}"))).toEqual(expected);
    expect((await reader.sparql("ASK {}")).status).toBe(404);
    state.catalog = { ...able, people: [] };
    expect(await text(program.sparql("ASK {}"))).toEqual(expected);
    state.catalog = able;
    expect((await program.sparql("ASK {}")).status).toBe(200);
    await reader.call("/sign-out");
    expect(await text(program.sparql("ASK {}"))).toEqual(expected);
    expect(await (await program.graphql(TOTAL)).json()).toEqual({ errors: [{ message: (JSON.parse(expected[1]) as { error: string }).error }] });
  });

  test("ends after 8 hours, with the server, or when its owner signs out anywhere", async () => {
    const { signIn } = start(), other = start();
    const [reader, again, reviewer] = [await signIn("Reader"), await signIn("Reader"), await signIn("Reviewer")];
    const { token, until } = await reader.token(), minutes = 60_000;
    expect(until - Date.now()).toBeWithin(479 * minutes, 480 * minutes + 1);
    const works = async (program: { sparql: (query: string) => Promise<Response> }) => (await program.sparql("ASK {}")).status === 200;
    expect(await works(other.asker({ authorization: "Bearer " + token }))).toBe(false);

    const [mine, hers] = [await reader.program(), await reviewer.program()];
    setSystemTime(Date.now() + 479 * minutes);
    expect([await works(mine), await works(hers)]).toEqual([true, true]);
    setSystemTime(Date.now() + 2 * minutes);
    expect([await works(mine), await works(hers)]).toEqual([false, false]);
    setSystemTime();
    // Signing out takes the tokens from every browser along, and nobody else's. It also works for a session whose time has just run out.
    setSystemTime(Date.now() + 61 * minutes);
    expect((await again.call("/session")).status).toBe(401);
    expect([await works(mine), await works(hers)]).toEqual([true, true]);
    await again.call("/sign-out");
    expect([await works(mine), await works(hers)]).toEqual([false, true]);
  });

  test("is one of at most five, and one more ends the oldest", async () => {
    const reader = await start().signIn("Reader");
    const programs: Awaited<ReturnType<typeof reader.program>>[] = [], answers: number[] = [];
    for (let i = 0; i < 6; i++) programs.push(await reader.program());
    for (const { sparql } of programs) answers.push((await sparql("ASK {}")).status);
    expect(answers).toEqual([401, 200, 200, 200, 200, 200]);
  });
});

describe("readers with different access", () => {
  /** Only the second audience has a record of the class Probe. */
  const release = () => twoAudiences(drafts => {
    drafts[0].items!.Probe = { label: "Probe", category: "class" };
    drafts[3].items!.hidden = { label: "Hidden status probe", type: "Probe" };
  });
  const SCHEMA = "{ __schema { types { name description fields { name } inputFields { name } possibleTypes { name } } } }";

  test("get different answers to the same questions, and no trace of the rest", async () => {
    const { signIn } = start({ directory: new Directory(release()) });
    const [reader, reviewer] = [await signIn("Reader"), await signIn("Reviewer")];
    const id = (name: string) => "https://example.org/id/" + name;
    const questions: ((who: typeof reader) => Promise<Response>)[] = [
      who => who.sparql(EVERYTHING), who => who.sparql("SELECT ?g (COUNT(*) AS ?n) { GRAPH ?g { ?s ?p ?o } } GROUP BY ?g"),
      who => who.sparql(`DESCRIBE <${id("t1")}>`, "text/turtle"), who => who.sparql("CONSTRUCT { ?s ?p ?o } { ?s ?p ?o }", "application/n-triples"),
      who => who.graphql("{ records { total records { id label className ... on Target { statusValues recorded { total records { label } } } } } }"),
      who => who.graphql("{ records { total records { id label className notes { text source } ... on Target { status recorded { total records { label } links { facts { source why { rule } } } } } } } }"),
      who => who.graphql(SCHEMA), who => who.call("/items", { iris: ["t1", "secret", "hidden"].map(id) }),
    ];
    for (const [i, ask] of questions.entries()) {
      const [[, seen], [, all]] = [await text(ask(reader)), await text(ask(reviewer))];
      expect(`${i} ${seen === all}`).toBe(`${i} ${i === 4}`);
      for (const word of [...HIDDEN, "Probe", "hidden"]) if (word !== "Probe" || i !== 0 && i !== 3) expect(seen).not.toContain(word);
    }
    // The class is in the shared ontology, so everyone may know it. That it has records is what only some may know.
    expect(await total(reader.graphql(TOTAL))).toBe(6);
    expect(await total(reviewer.graphql(TOTAL))).toBe(8);
    for (const { sparql } of [await reader.program(), reader]) expect(await rows(sparql(RECORDS))).toHaveLength(6);
    for (const { sparql } of [await reviewer.program(), reviewer]) expect(await rows(sparql(RECORDS))).toHaveLength(8);
  });

  test("get the same answer about something hidden as about something invented", async () => {
    const { signIn } = start({ directory: new Directory(release()) });
    const [reader, reviewer] = [await signIn("Reader"), await signIn("Reviewer")];
    const [record, graph] = [(id: string) => `<https://example.org/id/${id}>`, (id: string) => `<urn:procyon:graph:${id}:1>`];
    const pairs: [hidden: string, invented: string, ask: (who: typeof reader, name: string) => Promise<Response>][] = [
      ["secret", "ghost1", (who, id) => who.sparql(`SELECT * { ${record(id)} ?p ?o }`)], ["secret", "ghost1", (who, id) => who.sparql(`DESCRIBE ${record(id)}`, "application/n-triples")],
      ["secret", "ghost1", (who, id) => who.sparql(`ASK { ?s ?p ${record(id)} }`, "*/*")], ["b", "z", (who, id) => who.sparql(`SELECT * { GRAPH ${graph(id)} { ?s ?p ?o } }`)],
      ["b", "z", (who, id) => who.sparql(`SELECT * FROM ${graph(id)} { ?s ?p ?o }`)], ["b", "z", (who, id) => who.sparql(`SELECT * FROM NAMED ${graph(id)} { GRAPH ?g { ?s ?p ?o } }`)],
      ["Receptor 99", "Receptor 98", (who, label) => who.sparql(`ASK { ?s ?p "${label}" }`, "*/*")], ["Receptor 99", "Receptor 98", (who, label) => who.graphql(`{ records(search: "${label}") { total next records { id } } }`)],
      ["secret", "ghost1", (who, id) => who.graphql(`{ targets(where: { recorded: { record: "${id}" } }) { total } }`)], ["probes", "proves", (who, name) => who.graphql(`{ ${name} { total } }`)],
      ["Probe", "Prove", (who, name) => who.graphql(`{ records { records { ... on ${name} { id } } } }`)], ["Probe", "Prove", (who, name) => who.graphql(`{ __type(name: "${name}") { name fields { name } } }`)],
      ["secret", "ghost1", (who, id) => who.call("/items", { iris: ["https://example.org/id/" + id] })],
    ];
    for (const [hidden, invented, ask] of pairs) {
      const one = await ask(reader, hidden), other = await ask(reader, invented);
      expect([...one.headers]).toEqual([...other.headers]);
      expect(await text(one)).toEqual([other.status, (await other.text()).replaceAll(invented, hidden)]);
      // The question is one that does find it for someone who may see it.
      expect(await text(ask(reviewer, hidden))).not.toEqual(await text(ask(reader, hidden)));
    }
  });

  test("can't find out which namespaces a release knows", async () => {
    const fixture = twoAudiences();
    fixture.manifest.namespaces["https://example.org/hidden/"] = "";
    const reader = await start({ directory: new Directory(fixture) }).signIn("Reader");
    const items = async (iris: unknown) => await text(reader.call("/items", { iris }));
    const [status, body] = await items(["https://example.org/id/t1", "https://example.org/terms#Target", "https://example.org/hidden/t1", "https://example.org/nowhere/t1", "t1", "?", "urn:procyon:graph:a:1"]);
    expect(status).toBe(200);
    expect(JSON.parse(body)).toEqual({
      "https://example.org/id/t1": { id: "t1", label: "Target 1", category: "entity", type: "Target", typeLabel: "Target", code: "T-001", graph: "a" },
      "https://example.org/terms#Target": { id: "Target", label: "Target", category: "class", typeLabel: "Class", graph: "terms" },
    });
    for (const wrong of [undefined, "https://example.org/id/t1", [1], [""], Array(501).fill("https://example.org/id/t1")]) expect((await items(wrong))[0]).toBe(404);
  });

  test("move on with a new release, and don't notice one that only changes what is hidden", async () => {
    const { directory, signIn } = start();
    const [reader, reviewer] = [await signIn("Reader"), await signIn("Reviewer")];
    const see = async (who: typeof reader) => {
      const response = await who.sparql(EVERYTHING);
      return { snapshot: response.headers.get("procyon-snapshot"), everything: await response.text(), graphql: await (await who.graphql("{ records { total records { label } } }")).text() };
    };
    const [first, all] = [await see(reader), await see(reviewer)];
    directory.write(twoAudiences(drafts => { drafts[3].items!.extra = { label: "Another hidden one", type: "Receptor" }; }));
    expect(await see(reader)).toEqual(first);
    const after = await see(reviewer);
    expect(after.snapshot).not.toBe(all.snapshot);
    expect(after.everything).toContain("Another hidden one");

    directory.write(twoAudiences(drafts => { drafts[1].items!.r3 = { label: "Receptor 3", type: "Receptor" }; }));
    const now = await see(reader);
    expect(now.snapshot).not.toBe(first.snapshot);
    expect(now.everything).toContain("Receptor 3");
    // The index for GraphQL is built beside the old one, which answers until then.
    for (let i = 0; i < 100 && await total(reader.graphql(TOTAL)) < 7; i++) await Bun.sleep(20);
    expect(JSON.parse((await see(reader)).graphql)).toMatchObject({ data: { records: { total: 7 } }, extensions: { snapshot: now.snapshot } });
  });

  test("lose a graph with the next question once it is withdrawn", async () => {
    const { directory, signIn } = start();
    const reader = await signIn("Reader");
    expect(await rows(reader.sparql(RECORDS))).toHaveLength(6);
    directory.point({ quarantined: ["a"] });
    expect(await rows(reader.sparql(RECORDS))).toEqual([]);
    expect(await total(reader.graphql(TOTAL))).toBe(0);
  });
});

test("nobody gets an answer, an explanation or a suggestion when access is removed meanwhile", async () => {
  const { state, access } = switchable();
  const { signIn } = start({ access, sparql: { deadline: 300 } });
  const reader = await signIn("Reader"), program = await reader.program();
  const wrong = "{ target { id } }";
  expect((await text(program.graphql(wrong)))[1]).toContain("Did you mean \\\"targets\\\"");
  for (const ask of [...[reader, program].flatMap(({ sparql, graphql }) => [() => sparql(RECORDS), () => sparql("SELECT"), () => graphql(TOTAL), () => graphql(wrong)]),
    () => reader.call("/examples"), () => reader.call("/items", { iris: ["https://example.org/id/t1"] }), () => reader.call("/token")]) {
    state.catalog = able;
    state.calls = 0;
    state.onCall = () => { if (state.calls === 2) state.catalog = people; };
    const [status, said] = await text(ask());
    expect(status).toBe(401);
    expect(said).not.toMatch(/target|receptor|expected|t1|total|"token"/i);
  }
  state.onCall = () => {};
  state.catalog = able;
  const late = program.sparql(ENDLESS);
  await Bun.sleep(50);
  await reader.call("/sign-out");
  expect((await late).status).toBe(401);
});

describe("one person", () => {
  test("goes on working while a query of theirs has to be stopped", async () => {
    const { log, signIn } = start({ sparql: { deadline: 700 } });
    const reader = await signIn("Reader"), program = await reader.program();
    await Promise.all([reader.sparql("ASK {}"), reader.graphql(TOTAL)]);
    const began = performance.now(), endless = text(program.sparql(ENDLESS)).then(answer => ({ answer, after: performance.now() - began }));
    expect(await reader.ask("describe", { id: "t1" })).toMatchObject({ complete: true, data: { item: { label: "Target 1" } } });
    expect(await total(program.graphql(TOTAL))).toBe(6);
    expect(performance.now() - began).toBeLessThan(500);
    const { answer, after } = await endless;
    expect(answer).toEqual([422, JSON.stringify({ error: "This query took too long and was stopped. Narrow it down, or ask for less at a time." })]);
    expect(after).toBeWithin(600, 1500);
    expect(await rows(program.sparql(RECORDS))).toHaveLength(6);
    expect(log).toEqual([{ event: "query-stopped", detail: "It took too long" }]);
  });

  test("can ask two questions at once, whoever asks them, and never holds up another", async () => {
    const { signIn } = start({ sparql: { deadline: 700 } });
    const [reader, reviewer] = [await signIn("Reader"), await signIn("Reviewer")], program = await reader.program();
    const both = [reader.sparql(ENDLESS), program.sparql(ENDLESS)];
    await Bun.sleep(100);
    for (const { sparql, graphql } of [reader, program]) {
      for (const third of [await sparql("ASK {}"), await graphql(TOTAL)]) {
        expect([third.status, third.headers.get("retry-after")]).toEqual([503, "2"]);
        expect(await third.text()).toContain("Too many queries are running. Wait a moment and ask again.");
      }
    }
    expect((await reader.ask("catalog")).complete).toBe(true);
    expect(await total(reviewer.graphql(TOTAL))).toBe(7);
    expect(await rows(reviewer.sparql(RECORDS))).toHaveLength(7);
    for (const response of await Promise.all(both)) expect(response.status).toBe(422);
    expect((await reader.sparql("ASK {}")).status).toBe(200);
  });

  test("gets a sentence instead of part of a very large answer", async () => {
    const reader = await start().signIn("Reader");
    for (const [what, sentence] of [["?a", "more than 100,000 rows. Add LIMIT"], ["*", "larger than 32 MB. Ask for less at a time"]]) {
      expect(await text(reader.sparql(`SELECT ${what} { ?a ?b ?c . ?d ?e ?f . ?g ?h ?i . ?j ?k ?l }`))).toEqual([422, expect.stringContaining(sentence)]);
    }
    const deep = (levels: number): string => levels ? `recorded(first: 500) { records { inverseRecorded(first: 500) { records { ${deep(levels - 1)} } } } }` : "id";
    expect((await text(reader.graphql(`{ targets { records { ${deep(8)} } } }`)))[1]).toContain("Lists inside lists multiply, so ask for fewer records with `first`");
  });

  test("hears that SPARQL isn't available when the released RDF is damaged, and can still use the rest", async () => {
    const { directory, log, signIn } = start();
    const reader = await signIn("Reader");
    await Bun.write(`${directory.path}/rdf/${directory.live.manifest.graphs.find(({ id }) => id === "a")!.rdf}.nq`, "");
    const answer = await reader.sparql(RECORDS);
    expect([answer.status, answer.headers.get("retry-after"), await answer.text()]).toEqual([503, "30", JSON.stringify({ error: "This can't be answered right now. Try again later." })]);
    expect(await total(reader.graphql(TOTAL))).toBe(6);
    expect(log).toEqual([{ event: "graphs-refused", detail: "a: its RDF doesn't match its digest" }]);
  });
});

test("the examples always have an answer, whatever things are called", async () => {
  const strange = 'A "strange" \\ {name} # ?x “Ω”';
  const releases = [
    twoAudiences(), twoAudiences(drafts => { for (const name of ["Target", "recorded", "associated"]) drafts[0].items![name].label = strange; }),
    // Definitions alone, without any records.
    twoAudiences(drafts => { drafts.splice(1); }),
  ];
  for (const [i, release] of releases.entries()) {
    const { signIn } = start({ directory: new Directory(release) });
    for (const person of ["Reader", "Reviewer"]) {
      const { call, sparql, graphql } = await signIn(person);
      const examples = await (await call("/examples")).json() as Example[];
      expect(examples.map(({ language }) => language)).toEqual(i === 2 ? ["sparql", "graphql"] : ["sparql", "sparql", "sparql", "graphql", "graphql", "graphql"]);
      expect(JSON.stringify(examples)).not.toContain("Hidden");
      for (const { language, about, query } of examples) {
        expect(about).toMatch(/^[A-Z][^.]+\.$/);
        if (language === "sparql") expect((await rows(sparql(query))).length).toBeGreaterThan(0);
        else expect(await (await graphql(query)).text()).toMatch(/^{"data":.*"label":"(Target|Receptor) |^{"data":{"__schema":.*"name":"records"/);
      }
    }
  }
});

test("logs hold no question, no answer and no token, whatever goes wrong", async () => {
  const { directory, log, signIn } = start({ sparql: { deadline: 300 } });
  const reader = await signIn("Reader"), { token } = await reader.token();
  const deep = `SELECT * { ${"{".repeat(5000)}${"}".repeat(5000)} } # MARKER`;
  for (const query of [`${ENDLESS} # MARKER`, deep, "SELECT MARKER", "ASK { ?s ?p 'MARKER' }", "INSERT DATA { <urn:MARKER> a <urn:MARKER> }"]) await reader.sparql(query);
  for (const query of ["{ MARKER }", 'mutation { MARKER }', `{ records(search: "MARKER") { total } }`]) await reader.graphql(query);
  await reader.call("/items", { iris: ["urn:MARKER"] });
  directory.write(twoAudiences(drafts => { drafts[1].items!.r3 = { label: "MARKER", type: "Receptor" }; }));
  await Bun.write(`${directory.path}/rdf/${directory.live.manifest.graphs[0].rdf}.nq`, "<urn:MARKER> <urn:MARKER> <urn:MARKER> .");
  await reader.sparql("ASK { ?s ?p 'MARKER' }");
  expect(log.map(({ event }) => event)).toEqual(["query-stopped", "query-stopped", "release-changed", "graphs-refused"]);
  for (const word of ["MARKER", token, reader.cookie.split("=")[1], "Reader", "Receptor"]) expect(JSON.stringify(log)).not.toContain(word);
});
