/** Live databases as a reader sees them: two that are linked, and one that stops answering. */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { check } from "./rules";

const { NODE_ENV: _, ...env } = process.env;
let folder: string, server: ChildProcess, link: string;
const file = (name: string) => join(folder, name);
const bun = (...args: string[]) => {
  const { status, stderr } = spawnSync("bun", args, { env, encoding: "utf8" });
  expect(status, stderr).toBe(0);
};
const write = (name: string, sql: string) => bun("-e", "new (require('bun:sqlite').Database)(process.argv[1]).run(process.argv[2])", file(name), sql);

test.beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), "procyon-live-test-"));
  write("lab.db", `CREATE TABLE marker (id INTEGER PRIMARY KEY, name TEXT NOT NULL, gene TEXT); INSERT INTO marker VALUES (1, 'CD3', 'CD3E'), (2, 'CD4', 'CD4'), (3, 'CD56', NULL);
    CREATE TABLE antibody (id INTEGER PRIMARY KEY, name TEXT NOT NULL, clone TEXT, marker_id INTEGER REFERENCES marker (id)); INSERT INTO antibody VALUES (1, 'Anti-CD4', 'EX-1', 2), (2, 'Anti-CD3', 'EX-2', 1)`);
  write("reference.db", `CREATE TABLE gene (symbol TEXT PRIMARY KEY NOT NULL, title TEXT NOT NULL, found_at INTEGER REFERENCES site (id)); INSERT INTO gene VALUES ('CD3E', 'CD3 epsilon', 1), ('CD4', 'CD4 molecule', 2);
    CREATE TABLE site (id INTEGER PRIMARY KEY, name TEXT NOT NULL, latitude REAL, longitude REAL); INSERT INTO site VALUES (1, 'Basel', 47.5596, 7.5886), (2, 'Porto', 41.1579, -8.6291)`);
  const addresses = ["lab.db", "reference.db"].map(name => "sqlite:" + file(name));
  bun("sources/index.ts", ...addresses, "--write-mapping", file("mapping.json"));
  // The symbol of a gene becomes a link to it, in the other database.
  const mapping = JSON.parse(readFileSync(file("mapping.json"), "utf8")) as { classes: { id: string; attributes: object[] }[]; links: object[] };
  mapping.classes.find(({ id }) => id === "Marker")!.attributes = [];
  mapping.links.push({ id: "Marker_gene", label: "Gene", from: "Marker", to: "Gene", columns: ["gene"] });
  writeFileSync(file("mapping.json"), JSON.stringify(mapping));
  server = spawn("bun", ["server/open.ts", "--live", ...addresses, "--mapping", file("mapping.json")], { env, stdio: ["ignore", "pipe", "inherit"] });
  link = await new Promise(resolve => { server.stdout!.on("data", (data: Buffer) => { const [found] = /http:\S+#code=\S+/.exec(data.toString()) ?? []; if (found) resolve(found); }); });
});
test.afterEach(() => {
  server.kill();
  rmSync(folder, { recursive: true });
});

// The checker is a script of its own, which the app's own policy would rightly refuse.
test.use({ bypassCSP: true });
const details = (page: Page) => page.getByRole("complementary", { name: "Details" });
const results = (page: Page) => page.getByRole("complementary", { name: "Search" });
const search = (page: Page, text: string) => page.getByLabel("Search records, classes and relationships").fill(text);

test("two live databases are one graph, and everything in it says that it is live", async ({ page }) => {
  await page.goto(link);
  await page.getByRole("button", { name: "Live · Lab and 1 more" }).click();
  await expect(page.getByRole("dialog")).toContainText("Read from the database for each question. Nothing here has been checked or released");
  await check(page, "about live data");
  await page.keyboard.press("Escape");

  await search(page, "cd4");
  await expect(results(page)).toContainText("3 results");
  await results(page).getByRole("button", { name: /^CD4 Marker/ }).click();
  await page.getByRole("main").getByRole("button", { name: /Gene/ }).click();
  await expect(page.locator(".detail-line")).toContainText("2 records, 1 link");
  await page.getByRole("button", { name: "Table", exact: true }).click();
  await page.getByRole("table").getByRole("button", { name: "Gene", exact: true }).first().click();
  await expect(details(page)).toContainText("Lab, live");
  await expect(details(page)).toContainText("Read from the database just now. It has not been checked or released.");
  await check(page, "a live link");

  await page.getByRole("button", { name: "Ask", exact: true }).click();
  await page.getByLabel("In your own words").fill("Which markers have no gene link?");
  await page.getByRole("main").getByRole("button", { name: "Ask", exact: true }).click();
  await expect(page.getByRole("region", { name: "Answer" })).toContainText("1 record");
  await expect(page.getByRole("region", { name: "Answer" }).getByRole("table")).toContainText("CD56");

  // Numbers and places work across both databases too.
  await page.getByLabel("In your own words").fill("How many markers per gene?");
  await page.getByRole("main").getByRole("button", { name: "Ask", exact: true }).click();
  const answer = page.getByRole("region", { name: "Answer" });
  await expect(answer.getByRole("row")).toHaveCount(4);
  await answer.getByRole("button", { name: "1 record, CD4 molecule" }).click();
  await expect(page.getByRole("dialog").getByRole("button", { name: "CD4", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await check(page, "numbers from live databases");
  await page.getByLabel("In your own words").fill("Where are the genes?");
  await page.getByRole("main").getByRole("button", { name: "Ask", exact: true }).click();
  await expect(page.getByRole("application", { name: "Map of 2 places" })).toBeVisible();
  await check(page, "a map of live records");
});

test("a database that stops answering is named, and the other one goes on", async ({ page }) => {
  await page.goto(link);
  await expect(page.getByRole("button", { name: /^Live/ })).toBeVisible();
  const before = readFileSync(file("reference.db"));
  writeFileSync(file("reference.db"), "This is no database any more.");
  await search(page, "cd4");
  const missing = page.getByText("Reference didn't answer, so what it holds is missing here.");
  await expect(missing).toBeVisible();
  await expect(results(page).getByRole("button", { name: /^CD4 Marker/ })).toBeVisible();
  await expect(results(page)).not.toContainText("CD4 molecule");
  await page.reload();
  await page.getByRole("button", { name: "No answer from Reference" }).click();
  await expect(page.getByRole("dialog")).toContainText("This database doesn't answer at the moment, so its records are missing everywhere.");
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await check(page, "a missing database in " + colorScheme);
  }
  await page.keyboard.press("Escape");

  await search(page, "cd4 ");
  await expect(missing).toBeVisible();
  writeFileSync(file("reference.db"), before);
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(results(page)).toContainText("CD4 molecule");
  await expect(missing).toHaveCount(0);
});
