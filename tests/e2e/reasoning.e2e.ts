/** Conclusions with several steps in the browser, from an ontology and a file of rules that someone opens. */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";

let folder: string, server: ChildProcess, output = "";
const links = () => output.match(/http:\S+#code=\S+/g) ?? [];

test.beforeAll(async () => {
  folder = mkdtempSync(join(tmpdir(), "procyon-reasoning-test-"));
  const { NODE_ENV: _, ...env } = process.env;
  server = spawn("bun", ["server/open.ts", "release/tests/cells.ttl", "release/tests/cells.rules"], { env: { ...env, TMPDIR: folder }, stdio: ["ignore", "pipe", "pipe"] });
  for (const stream of [server.stdout!, server.stderr!]) stream.on("data", (data: Buffer) => { output += data; });
  await expect.poll(() => links().length, { message: "It never printed a link", timeout: 20_000 }).toBeGreaterThan(0);
});
test.afterAll(async () => {
  const ended = new Promise(resolve => server.once("exit", resolve));
  server.kill("SIGINT");
  await ended;
  rmSync(folder, { recursive: true });
});
test.beforeEach(async ({ page }) => {
  const link = links().at(-1)!;
  await page.goto(link);
  await page.getByRole("navigation", { name: "Sections" }).waitFor();
  await expect.poll(() => links().at(-1)).not.toBe(link);
});

const details = (page: Page) => page.getByRole("complementary", { name: "Details" });
const find = async (page: Page, name: string) => {
  await page.getByLabel("Search records, classes and relationships").fill(name);
  // A record has its class after its name. The filter for a class ends with a number.
  await page.getByRole("complementary", { name: "Search" }).getByRole("button", { name: new RegExp(`^${name} \\w`) }).click();
};

test("\"Why?\" leads from a conclusion down to the recorded facts, one step at a time, and back", async ({ page }) => {
  await find(page, "Th1 cell");
  await page.getByRole("main").getByRole("button", { name: /Influences Calculated/ }).click();
  await page.getByRole("button", { name: "Table", exact: true }).click();
  await page.getByRole("row", { name: /Th1 cell Influences Macrophage/ }).getByRole("button", { name: "Why?" }).click();

  const why = details(page), because = why.getByRole("listitem");
  await expect(because).toHaveText([/Th1 cell.*Secretes.*Interferon gamma.*Calculated/, /Interferon gamma.*Activates.*Macrophage.*Original/]);
  await expect(why).toContainText("A cell that secretes a messenger influences every cell the messenger activates.");
  await expect(why).toContainText("has a “Why?” of its own");
  // Both programs work out the fingerprint, each on its own. It covers the step below as well.
  await why.getByText("Fingerprint", { exact: true }).click();
  const fingerprint = await why.locator("code").innerText();
  const releases = join(folder, readdirSync(folder).find(name => name.startsWith("procyon-open-"))!, "releases/rdf");
  const rdf = readdirSync(releases).map(name => readFileSync(join(releases, name), "utf8")).join("\n");
  expect(rdf).toContain(`Th1:influences:Macrophage> <http://www.w3.org/ns/prov#wasGeneratedBy> <urn:procyon:proof:${fingerprint}>`);

  await because.first().getByRole("button", { name: "Why?" }).click();
  await expect(because).toHaveText([/Interferon gamma.*Secreted by.*Th1 cell.*Original/, /Secreted by.*Opposite of.*Secretes/]);
  await expect(why).toContainText("It follows from the original facts below.");
  await expect(why.getByRole("button", { name: "Why?" })).toHaveCount(0);
  await because.first().getByRole("button", { name: "Show on the graph" }).click();
  await expect(page.locator(".detail-line")).toContainText("Original · Interferon gamma → Secreted by → Th1 cell");

  for (let i = 0; i < 2; i++) await why.getByRole("button", { name: "Back" }).click();
  await expect(because.first()).toContainText("Secretes");
  await expect(why).toContainText("Influences through a messenger");
});

test("a class that follows from a definition counts, and leads to its definition", async ({ page }) => {
  await page.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: "Definitions" }).click();
  await page.getByRole("region", { name: "Rules" }).getByRole("button", { name: /Whatever is a T cell and expresses CD4 is a Helper T cell/ }).click();
  await expect(details(page).getByRole("listitem")).toHaveText([/Definition of Helper T cell.*Concludes.*Helper T cell/]);
  await page.getByRole("region", { name: "Classes" }).getByRole("row", { name: /^Helper T cell/ }).getByRole("button", { name: "1", exact: true }).click();
  await page.getByRole("complementary", { name: "Search" }).getByRole("button", { name: /^Th1 cell Helper T cell/ }).click();
  await expect(details(page).getByRole("heading", { name: "Th1 cell" })).toBeVisible();
});

test("an attribute can be the reason, and what doesn't fit together is a note", async ({ page }) => {
  await find(page, "Staining 1");
  await details(page).getByRole("button", { name: "Why?" }).click();
  await expect(details(page).getByRole("listitem")).toHaveText([/Staining 1.*Dilution.*200.*Original/]);
  await expect(details(page)).toContainText("A staining diluted more than 100 times is weak.");
  await find(page, "Sample 7");
  await expect(details(page)).toContainText("Contradiction. “Sample 7 is a T cell” and “Sample 7 is a B cell” can't both be true. Nothing is both a T cell and a B cell.");
  await find(page, "Staining 2");
  await expect(details(page).getByRole("heading", { name: "Staining 2" })).toBeVisible();
  await expect(details(page).getByRole("button", { name: "Why?" })).toHaveCount(0);
});
