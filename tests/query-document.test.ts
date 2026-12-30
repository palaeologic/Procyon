/** Runs every example in docs/query.md on the demo, and compares each answer with the one that the document shows. */
import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { ProgramToken } from "../contract/session.ts";
import { demo, demoReleases, ORIGINS } from "../server/demo.ts";
import { codeSignIn } from "../server/signin.ts";

const [ORIGIN] = ORIGINS, { host } = new URL(ORIGIN), codes = new Map<string, string>();
const { respond, pool, sparql } = demo({
  signIn: codeSignIn("demo", "urn:procyon:demo", ["Reviewer"], (person, code) => codes.set(person, code)),
  releases: demoReleases(".local/releases", () => {}), assets: new Map(), report: () => {},
});
/** For programs that need a real address. The name in the request is all that changes. */
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
  const headers = new Headers(request.headers);
  headers.set("host", host);
  return respond(new Request(ORIGIN + new URL(request.url).pathname, { method: request.method, headers, body: await request.arrayBuffer() }));
} });
afterAll(async () => { pool.close(); sparql.close(); await server.stop(true); });

const send = (path: string, headers: Record<string, string>, body: string) => respond(new Request(ORIGIN + path, { method: "POST", body, headers: { host, origin: ORIGIN, ...headers } }));
const json = { "content-type": "application/json" };
const signedIn = await send("/sign-in", json, JSON.stringify({ code: codes.get("Reviewer") }));
const cookie = signedIn.headers.get("set-cookie")!.split(";")[0];
const { token } = await (await send("/token", { ...json, cookie }, "{}")).json() as ProgramToken;

const blocks = [...readFileSync("docs/query.md", "utf8").matchAll(/^```(\w+)\n([^]*?)^```$/gm)].map(([, language, text]) => ({ language, text }));
const plain = (text: string) => text.replaceAll("\r\n", "\n").trim();
const answers: Record<string, (text: string) => Promise<unknown>> = {
  sparql: async text => plain(await (await send("/sparql", { "content-type": "application/sparql-query", accept: "text/csv", cookie }, text)).text()),
  // What `next` holds is different every time.
  graphql: async text => JSON.parse(JSON.stringify((await (await send("/graphql", { ...json, cookie }, JSON.stringify({ query: text }))).json() as { data: unknown }).data).replace(/"next":"[^"]+"/g, '"next":"…"')),
};

describe("docs/query.md", () => {
  for (const [i, { language, text }] of blocks.entries()) {
    if (language in answers) test(`${language}, example ${i + 1}`, async () => {
      const shown = blocks[i + 1].text;
      expect(await answers[language](text)).toEqual(language === "graphql" ? JSON.parse(shown) : plain(shown));
    });
  }
  test("has examples of every kind", () => expect(blocks.map(({ language }) => language).filter((one, i, all) => all.indexOf(one) === i)).toEqual(["sparql", "csv", "graphql", "json", "sh", "python", "text"]));

  const run = async (command: string[], env: Record<string, string>, typed = "") => {
    const child = Bun.spawn(command, { env: { PATH: process.env.PATH!, ...env }, stdin: new Blob([typed]), stdout: "pipe", stderr: "ignore" });
    return plain(await new Response(child.stdout).text());
  };
  const here = (text: string) => text.replaceAll("https://explorer.example.org", server.url.origin);
  const after = (language: string) => blocks[blocks.findLastIndex(block => block.language === language) + 1].text;
  for (const shell of ["bash", "zsh"]) test.skipIf(!Bun.which(shell) || !Bun.which("curl"))(`the commands, in ${shell}`, async () => {
    const commands = blocks.filter(block => block.language === "sh").map(block => here(block.text)).join("");
    expect(commands).not.toContain(token);
    expect(await run([shell, "-c", commands], {}, token + "\n")).toBe(plain(after("sh")));
  });
  test.skipIf(!Bun.which("python3"))("the program in Python", async () => {
    const program = blocks.filter(block => block.language === "python").map(block => here(block.text)).join("");
    expect(await run(["python3", "-c", program], { PROCYON_TOKEN: token })).toBe(plain(after("python")));
  });
});
