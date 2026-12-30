import { afterAll, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { gather, isSafe } from "./index.ts";
import { clean, lab, make } from "./sql/fixture.ts";
import { parseAddresses } from "./sql/index.ts";
import type { Mapping } from "./sql/mapping.ts";

const folder = mkdtempSync(join(tmpdir(), "procyon-import-"));
const file = (name: string, content?: string) => {
  if (content !== undefined) writeFileSync(join(folder, name), content);
  return join(folder, name);
};
const said = [spyOn(console, "log"), spyOn(console, "error")].map(spy => spy.mockImplementation(() => {}));
afterAll(async () => { said.forEach(spy => spy.mockRestore()); rmSync(folder, { recursive: true }); await clean(); });
const output = () => said.flatMap(spy => spy.mock.calls.flat()).join("\n");
const refusal = async (...args: string[]) => {
  const error: unknown = await gather(args, file("refused.nt")).then(() => undefined, (error: unknown) => error);
  expect(isSafe(error)).toBe(true);
  for (const name of ["refused.nt", "refused.nt.part"]) expect(existsSync(file(name))).toBe(false);
  return (error as Error).message;
};

test("databases and tables become one file, and everything else is passed on as it was", async () => {
  const { address } = await make("sqlite", "gather", lab("sqlite"));
  const table = file("notes.csv", "id,name\nN1,First note\n");
  const [into, mapping] = [file("all.nt"), file("mapping.json")];
  expect(await gather(["ontology.ttl", address, "--show", "classes", table, "--write-mapping", mapping], into)).toEqual([into, "ontology.ttl", "--show", "classes"]);
  const holds = (part: string) => readFileSync(into, "utf8").includes(part);
  for (const part of ["/id/Antibody-4>", '"First note"', "owl#versionInfo>", 'title> "Gather and notes"']) expect(holds(part)).toBe(true);
  expect(output()).toContain("Read 9 classes, 154 records and 245 links.\nLeft out:\n        4 tables that a framework such as Django keeps for itself");
  expect(output()).not.toContain(address);
  expect(await gather(["ontology.ttl", "--show", "classes"], file("none.nt"))).toEqual(["ontology.ttl", "--show", "classes"]);
  expect(existsSync(file("none.nt"))).toBe(false);

  // The mapping can be changed and used again.
  const changed = JSON.parse(readFileSync(mapping, "utf8")) as Mapping;
  Object.assign(changed, { base: "https://lab.example.org/", title: "Our lab", links: [], classes: [{ ...changed.classes.find(({ id }) => id === "Marker")!, label: "Surface marker" }] });
  await gather([address, "--mapping", file("changed.json", JSON.stringify(changed))], into);
  expect(holds('<https://lab.example.org/terms#Marker> <http://www.w3.org/2000/01/rdf-schema#label> "Surface marker"')).toBe(true);
  // Nothing of the longer file that was there before is left.
  expect(holds("Antibody")).toBe(false);
  expect(existsSync(into + ".part")).toBe(false);
});

test("each database and table can have a file of its own, and a link is in the file of the record that it starts from", async () => {
  const [own, genes] = await Promise.all([make("sqlite", "our_lab", lab("sqlite")), make("sqlite", "genes", `
    CREATE TABLE gene (symbol varchar(20) NOT NULL PRIMARY KEY, title varchar(80) NOT NULL); INSERT INTO gene VALUES ('CD4', 'CD4 molecule')`)]);
  mkdirSync(file("other"));
  const tables = [file("dyes.csv", "id,name\nD1,Violet\n"), file("vials.csv", "id,name,dye\nV1,First vial,Violet\n"), file("other/vials.csv", "id,name\nV2,Second vial\n")];
  const mapping = file("both.json");
  await gather([own.address, genes.address, "--write-mapping", mapping], file("both.nt"));
  const { links, ...rest } = JSON.parse(readFileSync(mapping, "utf8")) as Mapping;
  file("both.json", JSON.stringify({ ...rest, links: [...links, { id: "Marker_gene", label: "Gene", from: "Marker", to: "Gene", columns: ["gene_symbol"] }] }));

  const args = [own.address, genes.address, ...tables, "--mapping", mapping], into = file("apart");
  const files = await gather([...args, "ontology.ttl"], into, { apart: true });
  expect(files.pop()).toBe("ontology.ttl");
  expect(files.map(path => relative(into, path))).toEqual(["our_lab.nt", "genes.nt", "dyes.nt", "vials.nt", "4/vials.nt"]);
  expect(existsSync(into + ".part")).toBe(false);
  const lines = (path: string) => readFileSync(path, "utf8").trim().split("\n"), parts = files.map(lines);
  expect(parts.map(part => part.flatMap(line => / <http:\/\/purl\.org\/dc\/terms\/title> "(.*)" \.$/.exec(line)?.[1] ?? []))).toEqual([["Our lab"], ["Genes"], ["dyes"], ["vials"], ["vials"]]);
  const where = (...address: string[]) => parts.map((part, i) => part.some(line => address.every(part => line.includes(part))) ? i : -1).filter(i => i >= 0);
  expect([where("/id/Marker-2> ", "#Marker_gene> ", "/id/Gene-CD4> ."), where("#Marker_gene> ", "#label> "), where("/id/Gene-CD4> ", "#label> ")]).toEqual([[0], [0], [1]]);
  expect([where("/id/vials-V1> ", "/id/dyes-D1> ."), where("/id/dyes-D1> ", "#label> ")]).toEqual([[3], [2]]);

  // Together they say what the one file says, apart from the name of the whole.
  const content = (all: string[]) => all.filter(line => !/^<[^>]*\/> /.test(line)).sort();
  const [one] = await gather(args, file("one.nt"));
  expect(content(parts.flat())).toEqual(content(lines(one)));

  const failed = await gather([...args, file("bad.csv", "a,a\n1,2\n")], file("failed"), { apart: true }).then(() => "", (error: Error) => error.message);
  expect(failed).toContain("bad.csv");
  for (const name of ["failed", "failed.part"]) expect(existsSync(file(name))).toBe(false);
});

test("an API becomes part of the file, and only the API hears who asks", async () => {
  const heard: (string | null)[] = [];
  const type = { kind: "OBJECT", name: "Marker", description: null, possibleTypes: null, enumValues: null };
  const field = (name: string, type: object) => ({ name, description: null, args: [], type });
  const [text, marker] = [{ kind: "SCALAR", name: "String" }, { kind: "OBJECT", name: "Marker" }];
  using server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async request => {
    heard.push(request.headers.get("authorization"));
    const { query } = await request.json() as { query: string };
    if (query.includes("__schema")) return Response.json({ data: { __schema: { queryType: { name: "Query" }, types: [{ ...type, ...text, fields: null }, { ...type, name: "Query", fields: [field("markers", { kind: "LIST", name: null, ofType: marker })] }, { ...type, fields: [field("id", text), field("name", text)] }] } } });
    return Response.json({ data: { list: [Object.fromEntries([...query.matchAll(/(\w+): (id|name)/g)].map(([, alias, name]) => [alias, name === "id" ? "7" : "CD7"]))] } });
  } });
  const api = `http://127.0.0.1:${server.port}/graphql`, table = file("markers.csv", "id,name\n7,CD4\n"), into = file("api.nt");
  await gather([`lab=${api}`, table, "--headers", file("headers.txt", "\nAuthorization: Bearer canary\r\n")], into);
  const lines = readFileSync(into, "utf8");
  // Both have a record with the key 7. They stay two records.
  for (const part of ['<https://example.org/lab/id/Marker-7> <http://www.w3.org/2000/01/rdf-schema#label> "CD7"', "<https://example.org/tables/id/markers-7>", 'title> "Lab and markers"']) expect(lines).toContain(part);
  expect(lines + output()).not.toContain("canary");
  expect(new Set(heard)).toEqual(new Set(["Bearer canary"]));

  process.env.GRAPHQL_AUTHORIZATION = "Bearer from a variable";
  await gather([api, "--only", "marker"], into);
  delete process.env.GRAPHQL_AUTHORIZATION;
  expect(heard.at(-1)).toBe("Bearer from a variable");
  expect(readFileSync(into, "utf8")).toContain('title> "API at 127.0.0.1"');
  const [first, second] = await gather([`lab=${api}`, table], file("api"), { apart: true });
  expect([first, second].map(path => relative(file("api"), path))).toEqual(["markers.nt", "lab.nt"]);
  expect(readFileSync(second, "utf8")).toStartWith('<https://example.org/lab/> <http://www.w3.org/1999/02/22-rdf-syntax-ns#type> <http://www.w3.org/2002/07/owl#Ontology> .\n<https://example.org/lab/> <http://purl.org/dc/terms/title> "Lab" .');

  expect(await refusal(api, api)).toContain("one API at a time");
  expect(await refusal(api, "--headers", file("none.txt"))).toContain("can't be read");
  expect(await refusal(api, "--headers", file("bad.txt", "Bearer canary"))).not.toContain("canary");
  expect(await refusal("--only", "Marker", table)).toContain("need the address of an API");
  expect(await refusal(api, "--also")).toContain("the name of a field");
});

test("a mapping can be written without a copy of the data, which is all that live sources need", async () => {
  const { address } = await make("sqlite", "alone", lab("sqlite"));
  const run = (...args: string[]) => {
    const { exitCode, stdout, stderr } = Bun.spawnSync([process.execPath, "sources/index.ts", ...args]);
    return { exitCode, said: stdout.toString() + stderr.toString() };
  };
  const { exitCode, said } = run(address, "--write-mapping", file("alone.json"));
  expect([exitCode, said]).toEqual([0, expect.stringMatching(/^Left out:\n[^]*Written to \S+alone\.json\.\n$/)]);
  expect((JSON.parse(readFileSync(file("alone.json"), "utf8")) as Mapping).classes).toHaveLength(9);
  expect(run(address, "--write-mapping", join(folder, "none", "alone.json"))).toEqual({ exitCode: 1, said: "alone.json: can't be written there\n" });
  // A folder gets a file for each source, and is never written to twice.
  const [nightly, table] = [file("nightly") + "/", file("vials.csv", "id,name\nV1,Vial one\n")];
  expect(run("own=" + address, table, "--to", nightly)).toEqual({ exitCode: 0, said: expect.stringMatching(/Written to \S+nightly\/own\.nt, \S+nightly\/vials\.nt\. To look at it: bun run open \S+own\.nt \S+vials\.nt\n$/) });
  expect(run(table, "--to", nightly)).toEqual({ exitCode: 1, said: `${nightly}: this folder isn't empty\n` });
  // Someone's own changes are never written over.
  file("alone.json", "changed");
  expect(run(address, "--write-mapping", file("alone.json"))).toEqual({ exitCode: 1, said: "alone.json: is there already. To use it, write --mapping in place of --write-mapping\n" });
  expect(readFileSync(file("alone.json"), "utf8")).toBe("changed");
  expect(run(address)).toEqual({ exitCode: 1, said: expect.stringContaining("Say what to read") });
});

test("a connection that is protected badly is pointed out once, however often it is used", () => {
  said.forEach(spy => spy.mockClear());
  for (let i = 0; i < 2; i++) parseAddresses(["postgres://db.example.org/lab?sslmode=require"]);
  expect(said.flatMap(spy => spy.mock.calls)).toEqual([[expect.stringContaining("doesn't check who is at the other end")]]);
});

test("what can't be read is refused before anything is written, and never quoted", async () => {
  const { address } = await make("sqlite", "refuse", "CREATE TABLE loose (canary text)");
  expect(await refusal(address)).toContain("There is no table with a key");
  expect(await refusal("sqlite:" + file("none.sqlite3"))).toContain("no such file");
  expect(await refusal(address, address)).toContain("Two databases are called refuse");
  expect(await refusal(`one=${address}`, "--mapping", file("canary.json", "{"))).toBe("canary.json: not valid JSON");
  expect(await refusal(address, "--mapping")).toContain("--mapping needs the name of a file");
  expect(await refusal("--mapping", "x.json", "ontology.ttl")).toContain("needs the address of a database");
  expect(await refusal(file("bad.csv", "canary,canary\n1,2\n"))).not.toContain("canary");
});
