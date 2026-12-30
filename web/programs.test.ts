import { afterAll, describe, expect, test } from "bun:test";
import { curl, python, type Language } from "./programs";

const got: { path: string; body: string; headers: Record<string, string | null> }[] = [];
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
  const headers = Object.fromEntries(["authorization", "content-type", "accept"].map(name => [name, request.headers.get(name)]));
  got.push({ path: new URL(request.url).pathname, body: await request.text(), headers });
  return got.length % 2 ? new Response("an answer") : new Response("a reason", { status: 400 });
} });
afterAll(() => server.stop(true));

const run = async (command: string[]) => {
  const child = Bun.spawn(command, { env: { PATH: process.env.PATH, PROCYON_TOKEN: "invented" }, stdout: "pipe", stderr: "pipe" });
  return (await new Response(child.stdout).text()).trim();
};
const QUERIES = [
  "SELECT ?name {\n  ?x ?y ?name\n}", `# it's "quoted" $HOME \`id\` %s \\ 名前 ü '' \nASK { ?s ?p """a\\"b""" }`, "  { a }\n\n",
];

describe("an example sends exactly the query, and the token in a header, also when the answer is an error", () => {
  for (const [name, example, command] of [["curl", curl, ["sh", "-c"]], ["python3", python, ["python3", "-c"]]] as const) {
    test.skipIf(!Bun.which(name))(name, async () => {
      for (const language of ["sparql", "graphql"] as Language[]) for (const query of QUERIES) {
        const text = example(language, query, server.url.origin);
        expect(text).not.toContain("invented");
        got.length = 0;
        expect([await run([...command, text]), await run([...command, text])]).toEqual(["an answer", "a reason"]);
        const { path, body, headers } = got[0];
        expect([path, headers.authorization]).toEqual(["/" + language, "Bearer invented"]);
        const sent = language === "graphql" ? (JSON.parse(body) as { query: string }).query : body;
        // White space around it means nothing in either language.
        expect(sent.trim()).toBe(query.trim());
        expect(headers["content-type"]).toBe(language === "graphql" ? "application/json" : "application/sparql-query");
        expect(headers.accept).toBe(language === "graphql" ? "application/json" : "text/csv, text/turtle");
      }
    });
  }
});
