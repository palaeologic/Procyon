/**
 * The server as a deployment runs it: HTTPS in front, sign-in through a provider, settings from
 * the environment, and an access file that changes. Only the provider is made up.
 */
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { request as forward } from "node:http";
import { createServer, type Server } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { exportJWK, generateKeyPair, SignJWT } from "jose";

const LISTEN = "127.0.0.1:8461", ORIGIN = "https://localhost:8462", ISSUER = "https://localhost:8463";
let folder: string;
const file = (name: string) => join(folder, name);
const settings = () => ({
  PATH: process.env.PATH, HOME: process.env.HOME, NODE_EXTRA_CA_CERTS: file("ca.pem"),
  PROCYON_ORIGIN: ORIGIN, PROCYON_LISTEN: LISTEN, PROCYON_ISSUER: ISSUER, PROCYON_CLIENT_ID: "explorer", PROCYON_CLIENT_SECRET_FILE: file("secret"),
  PROCYON_RELEASES: ".local/releases", PROCYON_POLICY: "demo/policy.json", PROCYON_PINS: file("pins.txt"), PROCYON_ACCESS_FILE: file("access.json"),
  PROCYON_TITLE: "Test explorer", PROCYON_SESSION_MINUTES: "10",
});
const servers: Server[] = [];
let host: ChildProcess, log = "";

/** Someone who may read these graphs, or nobody at all. Written beside the old file and renamed, as docs/deploy.md asks. */
function allow(...graphs: string[]) {
  writeFileSync(file("next"), JSON.stringify({
    v: 1, roles: { reader: ["read", "history", "query"] }, audiences: { all: graphs },
    people: graphs.length ? [{ issuer: ISSUER, subject: "reader-1", roles: ["reader"], audiences: ["all"] }] : [],
  }));
  renameSync(file("next"), file("access.json"));
}
const EVERYTHING = ["definitions", "set-a", "set-a-calculated", "set-b", "set-b-calculated"];

function certificates() {
  const openssl = (...args: string[]) => execFileSync("openssl", args, { cwd: folder, stdio: "ignore" });
  openssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=Procyon test authority", "-keyout", "ca.key", "-out", "ca.pem");
  openssl("req", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=localhost", "-keyout", "site.key", "-out", "site.csr");
  writeFileSync(file("site.ext"), "subjectAltName=DNS:localhost");
  openssl("x509", "-req", "-days", "1", "-in", "site.csr", "-extfile", "site.ext", "-CA", "ca.pem", "-CAkey", "ca.key", "-CAcreateserial", "-out", "site.pem");
  return { key: readFileSync(file("site.key")), cert: readFileSync(file("site.pem")) };
}
const listen = (server: Server, address: string) => new Promise<void>(resolve => {
  servers.push(server);
  server.listen(Number(new URL(address).port), "localhost", resolve);
});

/** A provider that recognises everyone as the same person, and sends them straight back. */
async function provider(tls: { key: Buffer; cert: Buffer }) {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = { ...await exportJWK(publicKey), kid: "1", alg: "RS256" };
  const asked = new Map<string, { nonce: string; challenge: string }>();
  await listen(createServer(tls, async (request, response) => {
    const url = new URL(request.url!, ISSUER);
    const json = (value: unknown) => response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value));
    if (url.pathname === "/.well-known/openid-configuration") {
      return json({
        issuer: ISSUER, authorization_endpoint: ISSUER + "/authorize", token_endpoint: ISSUER + "/token", jwks_uri: ISSUER + "/keys",
        response_types_supported: ["code"], subject_types_supported: ["public"], id_token_signing_alg_values_supported: ["RS256"], code_challenge_methods_supported: ["S256"],
      });
    }
    if (url.pathname === "/keys") return json({ keys: [jwk] });
    if (url.pathname === "/authorize") {
      const code = randomUUID(), back = new URL(url.searchParams.get("redirect_uri")!);
      asked.set(code, { nonce: url.searchParams.get("nonce")!, challenge: url.searchParams.get("code_challenge")! });
      back.searchParams.set("code", code);
      back.searchParams.set("state", url.searchParams.get("state")!);
      return response.writeHead(302, { location: back.href }).end();
    }
    let body = "";
    for await (const part of request) body += part;
    const form = new URLSearchParams(body), known = asked.get(form.get("code") ?? "");
    if (!known || createHash("sha256").update(form.get("code_verifier")!).digest("base64url") !== known.challenge || form.get("client_secret") !== "not a real secret") {
      return response.writeHead(400).end();
    }
    const token = await new SignJWT({ nonce: known.nonce }).setProtectedHeader({ alg: "RS256", kid: "1" })
      .setIssuer(ISSUER).setAudience("explorer").setSubject("reader-1").setIssuedAt().setExpirationTime("5m").sign(privateKey);
    json({ access_token: randomUUID(), token_type: "Bearer", id_token: token });
  }), ISSUER);
}

/** Accepts HTTPS and passes everything on, the Host header included. */
const proxy = (tls: { key: Buffer; cert: Buffer }) => listen(createServer(tls, (request, response) => {
  request.pipe(forward({ host: "127.0.0.1", port: LISTEN.split(":")[1], path: request.url, method: request.method, headers: request.headers }, answer => {
    response.writeHead(answer.statusCode!, answer.headers);
    answer.pipe(response);
  }).on("error", () => response.writeHead(502).end()));
}), ORIGIN);

test.use({ ignoreHTTPSErrors: true, baseURL: ORIGIN });

test.beforeAll(async () => {
  folder = mkdtempSync(join(tmpdir(), "procyon-deployment-"));
  const tls = certificates();
  writeFileSync(file("secret"), "not a real secret\n");
  writeFileSync(file("pins.txt"), `# Approved for this test\n${JSON.parse(readFileSync(".local/releases/active.json", "utf8")).current}\n`);
  allow(...EVERYTHING);
  await Promise.all([provider(tls), proxy(tls)]);
  await start(settings());
});
async function start(env: NodeJS.ProcessEnv) {
  host = spawn("bun", ["dist/server/host.js"], { env, stdio: ["ignore", "ignore", "pipe"] });
  host.stderr!.on("data", (data: Buffer) => { log += data; });
  await expect.poll(() => fetch(`http://${LISTEN}/ready`).then(({ status }) => status, () => 0), { message: "The server didn't start", timeout: 15_000 }).toBe(200);
}
test.afterAll(() => {
  host?.kill("SIGKILL");
  for (const server of servers) server.close();
  rmSync(folder, { recursive: true });
});

async function signIn(page: Page) {
  await page.goto("/");
  await page.getByRole("link", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "What are you looking for?" })).toBeVisible();
}
const open = async (page: Page, name: string) => {
  await page.getByLabel("Search records, classes and relationships").fill(name);
  await page.getByRole("complementary", { name: "Search" }).getByRole("button", { name: new RegExp("^" + name, "i") }).click();
};

test("someone signs in through the provider, and a shared link survives the trip", async ({ page, context }) => {
  await page.goto("/#view=" + "x".repeat(43));
  await expect(page.getByRole("heading", { name: "Test explorer" })).toBeVisible();
  await page.getByRole("link", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "What are you looking for?" })).toBeVisible();
  await expect(page.getByRole("alert")).toContainText("That view isn't available.");
  expect(page.url()).toBe(ORIGIN + "/");
  // The cookie can't be read by a script, sent by another site or used on another host. Nothing is left of the sign-in itself.
  expect((await context.cookies(ORIGIN)).map(({ name, httpOnly, secure, sameSite, path }) => ({ name, httpOnly, secure, sameSite, path })))
    .toEqual([{ name: "__Host-procyon-session", httpOnly: true, secure: true, sameSite: "Lax", path: "/" }]);
  // Without a database nobody can save, so nobody is offered to.
  await expect(page.getByRole("button", { name: "Saved views" })).toHaveCount(0);
  // Reloading doesn't bring the link back.
  await page.reload();
  await expect(page.getByRole("heading", { name: "What are you looking for?" })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("a session that is about to end can be renewed without losing what is on screen", async ({ page, context }) => {
  await page.clock.install();
  await signIn(page);
  await open(page, "Target 014");
  const record = page.getByRole("complementary", { name: "Details" }).getByRole("heading", { name: "Target 014" });
  await expect(record).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.clock.fastForward("06:00");
  const warning = page.getByRole("alert");
  await expect(warning).toContainText("You will be signed out at");
  const [tab] = await Promise.all([context.waitForEvent("page"), warning.getByRole("link", { name: "Stay signed in" }).click()]);
  await expect(tab.getByRole("heading", { name: "What are you looking for?" })).toBeVisible();
  await page.clock.setSystemTime(new Date());
  await page.clock.runFor(61_000);
  await expect(warning).toHaveCount(0);
  await expect(record).toBeVisible();
});

test("access follows the file: less than everything means nothing on a dedicated server", async ({ page }) => {
  await signIn(page);
  await open(page, "Target 014");
  await expect(page.getByRole("complementary", { name: "Details" })).toContainText("Recorded receptor link");
  try {
    allow("definitions", "set-a", "set-a-calculated");
    await page.getByLabel("Search records, classes and relationships").fill("receptor");
    await expect(page.getByRole("heading", { name: "There is nothing here for you yet" })).toBeVisible();
    await expect(page.locator("body")).not.toContainText("Target 014");
  } finally {
    allow(...EVERYTHING);
  }
});

test("a program asks in SPARQL and GraphQL with a token, until its owner signs out", async ({ page, request }) => {
  await signIn(page);
  const token = await page.evaluate(async () => {
    const response = await fetch("/token", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    return (await response.json() as { token: string }).token;
  });
  const headers = { authorization: "Bearer " + token };
  const sparql = () => request.post("/sparql", { headers: { ...headers, accept: "text/csv", "content-type": "application/sparql-query" }, data: 'SELECT ?s { ?s <http://www.w3.org/2000/01/rdf-schema#label> "Target 014" }' });
  const answer = await sparql();
  expect([answer.status(), (await answer.text()).trim().split("\r\n").length]).toEqual([200, 2]);
  expect(await (await request.post("/graphql", { headers, data: { query: '{ targets(search: "target 014") { records { label } } }' } })).json())
    .toMatchObject({ data: { targets: { records: [{ label: "Target 014" }] } } });
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("link", { name: "Sign in" })).toBeVisible();
  expect((await sparql()).status()).toBe(401);
});

test("the log says what happened and nothing about anyone, and the server stops when asked", async () => {
  await expect.poll(() => log).toContain("\"started\"");
  for (const line of log.trim().split("\n")) expect(JSON.parse(line)).toMatchObject({ time: expect.any(String), event: expect.any(String) });
  expect(log).not.toMatch(/reader-1|target|receptor|secret/i);
  const ended = new Promise(resolve => host.once("exit", resolve));
  host.kill("SIGTERM");
  expect(await ended).toBe(0);
});

test("without access rules everyone who signs in sees everything, and the log says so", async ({ page }) => {
  const { PROCYON_ACCESS_FILE: _, ...open } = settings();
  allow();
  log = "";
  await start(open);
  await signIn(page);
  await page.getByLabel("Search records, classes and relationships").fill("receptor 027");
  await expect(page.getByText("1 result")).toBeVisible();
  expect(log).toContain("No access rules: everyone who signs in can read every graph");
});

test("the built demo starts itself and not the server for deployments beside it", () => {
  const { NODE_ENV: _, ...env } = process.env;
  const { status, stderr } = spawnSync("bun", ["dist/server/demo.js", "--container"], { env, encoding: "utf8" });
  expect(status).toBe(1);
  expect(stderr).toContain("--container only works inside a container");
  expect(stderr).not.toContain("not-started");
});

test("a wrong setting stops the start, by name and without its value", () => {
  const { status, stderr } = spawnSync("bun", ["dist/server/host.js"], { env: { ...settings(), PROCYON_ORIGIN: "http://wrong.example.org", PROCYON_ISOLATON: "workers" }, encoding: "utf8" });
  expect(status).toBe(1);
  expect(stderr).toContain("PROCYON_ISOLATON, PROCYON_ORIGIN");
  expect(stderr).not.toContain("wrong.example.org");
});

test("live databases take the place of a release, under the same access rules", async ({ page }) => {
  const ended = new Promise(resolve => host.once("exit", resolve));
  host.kill("SIGTERM");
  await ended;
  const bun = (...args: string[]) => execFileSync("bun", args, { stdio: "ignore" });
  const change = (statements: string) => bun("-e", "new (require('bun:sqlite').Database)(process.argv[1]).run(process.argv[2])", file("lab.sqlite3"), statements);
  change("CREATE TABLE box (id integer PRIMARY KEY, name text NOT NULL); INSERT INTO box VALUES (1, 'Blue box'); CREATE TABLE tube (id integer PRIMARY KEY, name text NOT NULL, box_id integer REFERENCES box (id)); INSERT INTO tube VALUES (1, 'First tube', 1)");
  bun("sources/index.ts", `lab=sqlite:${file("lab.sqlite3")}`, "--write-mapping", file("mapping.json"));
  writeFileSync(file("live.json"), JSON.stringify({ v: 1, mapping: "mapping.json", databases: [{ id: "lab", origin: "Example lab", address: "sqlite:" + file("lab.sqlite3") }] }));
  const { PROCYON_RELEASES: _, PROCYON_PINS: __, ...others } = settings();
  allow("lab");
  log = "";
  await start({ ...others, PROCYON_LIVE: file("live.json") });
  await signIn(page);
  await expect(page.getByRole("button", { name: "Live · Example lab" })).toBeVisible();
  await open(page, "Blue box");
  const details = page.getByRole("complementary", { name: "Details" });
  await expect(details.getByRole("button", { name: /^Box from/ })).toBeVisible();
  // What someone else writes is there with the next question.
  change("INSERT INTO tube VALUES (2, 'Second tube', 1)");
  await open(page, "Second tube");
  await expect(details.getByRole("heading", { name: "Second tube" })).toBeVisible();
  allow();
  await page.getByLabel("Search records, classes and relationships").fill("tube");
  await expect(page.getByRole("heading", { name: "There is nothing here for you yet" })).toBeVisible();
  for (const line of log.trim().split("\n")) expect(JSON.parse(line)).toMatchObject({ event: "started" });
});
