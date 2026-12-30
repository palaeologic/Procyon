import { afterAll, expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gather, isSafe } from "./index.ts";
import { clean, lab, make } from "./sql/fixture.ts";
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
  for (const part of ["/id/Antibody-4>", '"First note"', "owl#versionInfo>", 'title> "Gather"']) expect(holds(part)).toBe(true);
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
  expect(run(address)).toEqual({ exitCode: 1, said: expect.stringContaining("Say what to read") });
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
