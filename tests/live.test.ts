/** Live databases behind the server: who may read what, what happens when one is away, and what is refused at the start. */
import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Item, Reply } from "../contract/explorer.ts";
import type { AccessCatalog, View } from "../contract/session.ts";
import { openPolicy } from "../engine/fixture.ts";
import { resolve } from "../server/access.ts";
import type { Options } from "../server/app.ts";
import { deployLive, openLive, type LiveDatabases } from "../server/live.ts";
import { Unusable } from "../server/releases.ts";
import { clean as cleanDatabases, KINDS, lab, make } from "../sources/sql/fixture.ts";
import type { Mapping } from "../sources/sql/mapping.ts";
import { clean, people, server } from "./setup.ts";

const folder = mkdtempSync(join(tmpdir(), "procyon-live-"));
const said = [spyOn(console, "log"), spyOn(console, "error")].map(spy => spy.mockImplementation(() => {}));
const output = () => said.flatMap(spy => spy.mock.calls.flat()).join("\n");
const opened: LiveDatabases[] = [];
beforeEach(() => { said.forEach(spy => spy.mockClear()); });
afterEach(async () => { clean(); await Promise.all(opened.splice(0).map(one => one.close())); });
afterAll(async () => { said.forEach(spy => spy.mockRestore()); rmSync(folder, { recursive: true }); await cleanDatabases(); });

/** The first database is on a server when there is one for tests. */
const kind = KINDS.at(-1)!;
/** Two databases, with a link from one to the other, as a deployment names them. */
const reference = `
  CREATE TABLE gene (symbol varchar(20) NOT NULL PRIMARY KEY, title varchar(80) NOT NULL);
  INSERT INTO gene VALUES ('CD4', 'CD4 molecule'), ('CD8A', 'CD8 subunit alpha');`;
let made = 0;
async function deployment({ change = () => {}, away = false }: { change?: (mapping: Mapping, config: Record<string, unknown>) => void; away?: boolean } = {}) {
  const number = made++, file = (name: string) => join(folder, `${number}-${name}.json`);
  const [own, other] = await Promise.all([make(kind, "deployed_" + number, lab(kind)), make("sqlite", "reference", reference)]);
  await (await openLive(["own=" + own.address, other.address, "--write-mapping", file("mapping")], { policy: openPolicy, report: () => {} })).close();
  const mapping = JSON.parse(readFileSync(file("mapping"), "utf8")) as Mapping;
  mapping.links.push({ id: "Marker_gene", label: "Gene", from: "Marker", to: "Gene", columns: ["gene_symbol"] });
  const config = { v: 1, mapping: `${number}-mapping.json`, databases: [{ id: "own", origin: "Our lab", address: own.address }, { id: "reference", origin: "Reference genes", address: other.address }] };
  change(mapping, config);
  writeFileSync(file("mapping"), JSON.stringify(mapping));
  writeFileSync(file("live"), JSON.stringify(config));
  const path = other.address.slice("sqlite:".length);
  if (away) renameSync(path, path + ".away");
  const log: string[] = [];
  const start = async () => {
    const databases = await deployLive(file("live"), { policy: openPolicy, report: (event, detail) => { log.push(`${event} ${detail}`); } });
    opened.push(databases);
    return databases;
  };
  return { start, log, comeBack: () => renameSync(path + ".away", path) };
}
const access: AccessCatalog = { ...people, audiences: { standard: ["own"], extended: ["own", "reference"] } };
const behind = (databases: LiveDatabases, options: Partial<Options> = {}) =>
  server({ access: { decide: who => Promise.resolve(resolve(access, who)) }, options: { releases: databases, pool: databases, ...options } });
/** Everything an answer says, without the time at which it was read. */
const comparable = (reply: unknown) => JSON.stringify(reply).replaceAll(/"sourceAt":"[^"]*"/g, "");

describe("readers of live databases", () => {
  test("get only those that they were granted, and the same answer for what is hidden and what never was", async () => {
    const { signIn } = behind(await (await deployment()).start());
    const [reader, reviewer, visitor] = [await signIn("Reader"), await signIn("Reviewer"), await signIn("Visitor")];
    expect((await reviewer.ask("catalog")).graphs).toMatchObject([{ id: "own", origin: "Our lab", live: true }, { id: "reference", origin: "Reference genes", live: true }]);
    expect(((await reviewer.ask("describe", { id: "Gene-CD4" })) as Reply<"describe">).data!.item.label).toBe("CD4 molecule");
    expect((await reader.ask("catalog")).graphs.map(({ id }) => id)).toEqual(["own"]);
    for (const [hidden, invented] of [["Gene-CD4", "Gone-CD4"], ["Marker_gene", "Marker_gone"], ["Gene", "Gone"]]) {
      for (const [op, input] of [["describe", { id: hidden }], ["search", { text: hidden }], ["search", { text: "", type: hidden }], ["definitions", { id: hidden }], ["expand", { id: "Marker-2", predicate: hidden, direction: "out" }]] as const) {
        expect(comparable(await reader.ask(op, input))).toBe(comparable(await reader.ask(op, JSON.parse(JSON.stringify(input).replaceAll(hidden, invented)))));
      }
    }
    expect(comparable(await reader.ask("schema"))).not.toMatch(/gene"|Gene|reference/);
    expect(await visitor.ask("search", { text: "" })).toMatchObject({ graphs: [], total: 0, complete: true });
    expect(comparable(await visitor.ask("describe", { id: "Marker-1" }))).toBe(comparable(await visitor.ask("describe", { id: "Marker-0" })));
  });

  test("get nothing at all from a dedicated server that is meant for others", async () => {
    const { signIn } = behind(await (await deployment()).start(), { isolation: "dedicated" });
    expect((await (await signIn("Reviewer")).ask("search", { text: "cd4" })).total).toBe(6);
    expect(await (await signIn("Reader")).ask("search", { text: "cd4" })).toMatchObject({ graphs: [], total: 0 });
  });

  test("replay a saved view as far as they may see it", async () => {
    const { signIn } = behind(await (await deployment()).start());
    const [reader, reviewer] = [await signIn("Reader"), await signIn("Reviewer")];
    const view: View = {
      v: 1, seed: "Marker-2", layout: "radial", table: false,
      steps: [{ id: "Marker-2", predicate: "Antibody_target", direction: "in", pages: 1 }, { id: "Marker-2", predicate: "Marker_gene", direction: "out", pages: 1 }, { id: "Gene-CD4", predicate: "Marker_gene", direction: "in", pages: 1 }],
      path: { from: "Marker-2", to: "Gene-CD4", hops: 2 }, positions: { "Antibody-2": [10, 20], "Gene-CD4": [0, 0] }, hidden: ["Antibody-8", "Gene-CD4"],
    };
    const { id } = await (await reviewer.call("/views/save", { view, shared: true })).json() as { id: string };
    expect(await (await reviewer.call("/views/open", { id })).json()).toEqual(view);
    expect(await (await reader.call("/views/open", { id })).json()).toEqual({
      v: 1, seed: "Marker-2", layout: "radial", table: false, steps: [view.steps[0]], positions: { "Antibody-2": [10, 20] }, hidden: ["Antibody-8"],
    });
    expect(await (await reviewer.call("/views/list")).json()).toEqual([{ id, label: "CD4", steps: 3, shared: true, savedAt: expect.any(String) }]);
    const elsewhere = await (await reviewer.call("/views/save", { view: { ...view, seed: "Gene-CD4" }, shared: true })).json() as { id: string };
    expect((await reader.call("/views/open", elsewhere)).status).toBe(404);
  });

  test("stop waiting without holding up anyone else", async () => {
    const { signIn } = behind(await (await deployment()).start());
    const { ask, call } = await signIn("Reader");
    for (let i = 0; i < 10; i++) {
      const leave = new AbortController();
      const asked = call("/rpc", { v: 1, op: "search", input: { text: "cd" } }, leave.signal).catch(() => undefined);
      setTimeout(() => leave.abort(), i);
      await asked;
    }
    expect((await ask("search", { text: "cd4" })).total).toBe(5);
  });
});

describe("a database that is away", () => {
  test("is reported once, leaves the others alone, and takes part as soon as it is back", async () => {
    const { start, log, comeBack } = await deployment({ away: true });
    const databases = await start();
    const { signIn, send } = behind(databases);
    const reviewer = await signIn("Reviewer");
    const search = async () => await reviewer.ask("search", { text: "cd4", category: "entity" }) as Reply<"search">;
    const names = async () => (await search()).data!.items.map(({ label }: Item) => label);
    expect((await send("/ready")).status).toBe(200);
    expect(await search()).toMatchObject({ complete: false, reason: "unavailable", graphs: [{ id: "own" }, { id: "reference", missing: true }] });
    expect(await names()).not.toContain("CD4 molecule");
    expect((await reviewer.ask("describe", { id: "Gene-CD4" })).reason).toBe("unavailable");
    // Someone who may not see it doesn't hear that it is away either.
    const reader = await (await signIn("Reader")).ask("search", { text: "cd4" });
    expect(reader).toMatchObject({ complete: true, graphs: [{ id: "own" }] });
    expect(comparable(reader)).not.toContain("missing");
    await databases.look();
    expect(log).toEqual([expect.stringContaining("database-failed reference: there is no such file")]);

    comeBack();
    await databases.look();
    expect(await search()).toMatchObject({ complete: true });
    expect(await names()).toContain("CD4 molecule");
    expect(log.slice(1)).toEqual(["database-back reference: answers again"]);
  });

  test("is not used while its tables aren't what the mapping says, and the operator hears why", async () => {
    const { start, log } = await deployment({ change: ({ classes }) => { classes.find(({ id }) => id === "Gene")!.name = "canary"; } });
    const databases = await start();
    await databases.look();
    const { signIn } = behind(databases);
    expect(await (await signIn("Reviewer")).ask("search", { text: "cd4" })).toMatchObject({ reason: "unavailable", graphs: [{ id: "own" }, { id: "reference", missing: true }] });
    expect(log).toEqual([expect.stringMatching(/^database-failed mapping: classes\[\d+\]: a column isn't in the table/)]);
  });
});

describe("what stops the start", () => {
  const refusal = (promise: Promise<unknown>) => promise.then(() => "", (error: unknown) => {
    expect(error).toBeInstanceOf(Unusable);
    return (error as Error).message;
  });

  test("is a file that isn't right, by the field and never by what is in it", async () => {
    const refused = async (change: (mapping: Mapping, config: Record<string, unknown>) => void) => {
      const message = await refusal((await deployment({ change })).start());
      expect(message).not.toContain("canary");
      return message.replace(/^\d+-/, "");
    };
    expect(await refused((_, config) => { config.canary = 1; })).toBe("live.json: has a field that Procyon doesn't know");
    expect(await refused((_, config) => { delete config.mapping; })).toBe("live.json: mapping is missing");
    expect(await refused((_, config) => { config.databases = [{ id: "ca nary", origin: "x", address: "x" }]; })).toBe("live.json: databases[0]: id is not allowed");
    expect(await refused((_, config) => { config.databases = [{ id: "own", origin: "x", address: "https://canary.example.org" }]; })).toContain("An address starts with postgres://");
    expect(await refused((_, config) => { (config.databases as { id: string }[])[1].id = "other"; })).toContain("there is no database called that");
    expect(await refused(({ classes }) => { classes[0].label = ""; })).toContain("mapping.json: classes[0]: label is not allowed");
    expect(await refusal(deployLive(join(folder, "none.json"), { policy: openPolicy, report: () => {} }))).toBe("none.json: can't be read, or isn't valid JSON");
  });

  test("is a policy that not every database can keep, or that the mapping breaks", async () => {
    const { address } = await make("sqlite", "policy", lab("sqlite"));
    const open = (policy: object) => refusal(openLive([address], { policy: { v: 1, prohibited: { predicates: [], patterns: [], ...policy } }, report: () => {} }));
    expect(await open({ patterns: ["fine", "(?<=look)behind"] })).toContain("Pattern 2 of the policy uses something that not every database understands");
    expect(await open({ patterns: ["Clone"] })).toContain("a label or a description that the policy prohibits");
    expect(await open({ predicates: ["https://example.org/policy/terms#Antibody_clone"] })).toContain("an attribute or a link that the policy prohibits");
  });

  test("on someone's own computer, is anything that isn't a database", async () => {
    const { address } = await make("sqlite", "alone", lab("sqlite"));
    for (const args of [[], ["ontology.ttl"], [address, "notes.csv"], [address, "--show", "classes"]]) expect(await refusal(openLive(args, { policy: openPolicy, report: () => {} }))).toContain("Only databases can be shown live");
    expect(await refusal(openLive(["sqlite:" + join(folder, "none.sqlite3")], { policy: openPolicy, report: () => {} }))).toContain("no such file");
  });
});

test("someone can open databases of their own, and hears what is left out", async () => {
  const { address } = await make("sqlite", "own_lab", lab("sqlite"));
  const databases = await openLive([address], { policy: openPolicy, report: () => {} });
  opened.push(databases);
  expect(databases.title).toBe("Own lab");
  const { graphs } = await databases.live();
  expect(graphs.map(({ id, origin }) => [id, origin])).toEqual([["own_lab", "Own lab"]]);
  const reply = JSON.parse(await databases.run({ graphs, late: [] }, { kind: "ask", request: { v: 1, op: "search", input: { text: "anti-cd4 (2)" } } })) as Reply<"search">;
  expect(reply.data!.items[0]).toMatchObject({ id: "Antibody-2", graph: "own_lab" });
  expect(output()).toContain("Left out:\n        4 tables that a framework such as Django keeps for itself");
  expect(output()).not.toContain(address);
});
