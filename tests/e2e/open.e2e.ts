/** `bun run open`, from a file that an ontology editor could have written to a graph in the browser. */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";

const { NODE_ENV: _, ...clean } = process.env;
let folder: string, env: Record<string, string | undefined>;
test.beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "procyon-open-test-"));
  // Whatever the command writes lands in here, so the test sees what it leaves behind.
  env = { ...clean, TMPDIR: folder };
});
const running = new Set<ChildProcess>();
test.afterEach(() => {
  for (const process of running) process.kill();
  running.clear();
  rmSync(folder, { recursive: true });
});

class Opened {
  output = "";
  readonly process: ChildProcess;
  constructor(...args: string[]) {
    this.process = spawn("bun", ["server/open.ts", ...args], { env, stdio: ["ignore", "pipe", "pipe"] });
    running.add(this.process);
    for (const stream of [this.process.stdout!, this.process.stderr!]) stream.on("data", (data: Buffer) => { this.output += data; });
  }
  get links(): string[] {
    return this.output.match(/http:\S+#code=\S+/g) ?? [];
  }
  async first() {
    await expect.poll(() => this.links.length, { message: "It never printed a link", timeout: 20_000 }).toBe(1);
    return this.links[0];
  }
  stop() {
    const ended = new Promise(resolve => this.process.once("exit", resolve));
    this.process.kill("SIGINT");
    return ended;
  }
}
const details = (page: Page) => page.getByRole("complementary", { name: "Details" });
const find = async (page: Page, text: string, name: RegExp) => {
  await page.getByLabel("Search records, classes and relationships").fill(text);
  await page.getByRole("complementary", { name: "Search" }).getByRole("button", { name }).click();
};

test("an ontology with instances opens with one command, for one person, and leaves nothing behind", async ({ page, context }) => {
  const elsewhere: string[] = [];
  page.on("request", request => { if (!/^(http:\/\/127\.0\.0\.1:80\d\d\/|data:|blob:)/.test(request.url())) elsewhere.push(request.url()); });
  const opened = new Opened("examples/immunology.ttl");
  const link = await opened.first();
  expect(opened.output).toContain("18 classes, 20 relationships and attributes and 87 instances");

  await page.goto(link);
  await expect(page.getByRole("heading", { name: "What are you looking for?" })).toBeVisible();
  await expect(page.getByText("Immunology, a teaching example").first()).toBeVisible();
  await expect(page.getByText("Only you can see this, and only on this computer.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Saved views" })).toHaveCount(0);

  // Found by another name. Its links and their meaning come from the file.
  await find(page, "killer t cell", /^Cytotoxic T cell.*also called Killer T cell/);
  await expect(details(page)).toContainText("Kills cells that show a foreign peptide on MHC class I.");
  await page.getByRole("main").getByRole("button", { name: /Expresses/ }).click();
  await expect(page.locator(".detail-line")).toContainText("4 records, 3 links");

  // The file doesn't say what this one is. A rule works it out, and says why.
  await find(page, "ige receptor", /^High-affinity IgE receptor/);
  await details(page).getByRole("button", { name: "Why?" }).first().click();
  await expect(details(page)).toContainText("Leads to");
  await expect(details(page)).toContainText("Surface molecule");

  // The names of attributes never break inside a word, however long the name of the source is.
  await find(page, "igg", /^IgG/);
  await expect(details(page).locator(".attributes dt")).toHaveText(["Also called", "Binding sites", "Crosses the placenta"]);
  const broken = await details(page).locator(".attributes dt button").evaluateAll(all => all.filter(one => one.getClientRects().length > one.textContent!.split(" ").length).length);
  expect(broken).toBe(0);

  // The link has done its work. Another browser needs the next one.
  const other = await (await context.browser()!.newContext()).newPage();
  await other.goto(link);
  await expect(other.getByRole("alert")).toContainText("already been used");
  await expect(other.getByRole("heading", { name: "Immunology, a teaching example" })).toBeVisible();
  await expect.poll(() => opened.links.length).toBe(2);
  await other.goto(opened.links[1]);
  await expect(other.getByRole("heading", { name: "What are you looking for?" })).toBeVisible();

  expect(elsewhere).toEqual([]);
  expect(readdirSync(folder).some(name => name.startsWith("procyon-open-"))).toBe(true);
  expect(await opened.stop()).toBe(0);
  expect(readdirSync(folder).filter(name => name.startsWith("procyon-open-"))).toEqual([]);
});

test("your own files can be asked in SPARQL and GraphQL, and no process stays behind", async ({ page }) => {
  const opened = new Opened("examples/immunology.ttl");
  await page.goto(await opened.first());
  await page.getByRole("button", { name: "Query" }).click();
  for (const language of ["SPARQL", "GraphQL"]) {
    await page.getByRole("group", { name: "Language" }).getByRole("button", { name: language }).click();
    const cards = page.getByRole("region", { name: "Examples" }).getByRole("button");
    await expect(cards).toHaveCount(3);
    const titles = await cards.locator("b").allInnerTexts();
    await cards.first().click();
    for (const title of titles) {
      await page.getByRole("combobox", { name: "Examples" }).selectOption(title);
      await expect(page.getByRole("region", { name: "Answer" }).getByRole("heading", { name: language === "SPARQL" ? /^[1-9]\d* rows?$/ : "Answer" })).toBeVisible();
    }
  }
  // Rules find further classes for some of these records. Each class has the same number of records, however someone asks.
  const counts = await page.evaluate(async () => {
    const send = async (path: string, type: string, body: string) => (await fetch(path, { method: "POST", headers: { "content-type": type, accept: "application/json" }, body })).json();
    const app = await send("/rpc", "application/json", JSON.stringify({ v: 1, op: "schema", input: {} })) as { data: { classes: { item: { label: string }; records: number }[] } };
    const sparql = await send("/sparql", "application/sparql-query", `PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
      SELECT ?name (COUNT(DISTINCT ?x) AS ?n) { ?class a rdfs:Class ; rdfs:label ?name . ?x a ?class ; rdfs:label ?label } GROUP BY ?class ?name`) as { results: { bindings: Record<"name" | "n", { value: string }>[] } };
    const graphql = (query: string) => send("/graphql", "application/json", JSON.stringify({ query }));
    const { data: { __schema } } = await graphql("{ __schema { queryType { fields { name description } } } }") as { data: { __schema: { queryType: { fields: { name: string; description: string }[] } } } };
    const lists = __schema.queryType.fields.slice(2), { data } = await graphql(`{ ${lists.map(({ name }) => name + " { total }").join(" ")} }`) as { data: Record<string, { total: number }> };
    return app.data.classes.filter(({ records }) => records).map(({ item: { label }, records }) => [label, records,
      Number(sparql.results.bindings.find(({ name }) => name.value === label)?.n.value), data[lists.find(({ description }) => description.split(". ")[0] === label)!.name].total] as const);
  });
  expect(counts.length).toBeGreaterThan(10);
  expect(counts).toEqual(counts.map(([label, records]) => [label, records, records, records]));

  const children = spawnSync("pgrep", ["-P", String(opened.process.pid)], { encoding: "utf8" }).stdout.trim().split("\n");
  expect(children).toEqual([expect.stringMatching(/^\d+$/)]);
  expect(await opened.stop()).toBe(0);
  await expect.poll(() => spawnSync("ps", ["-p", children[0]]).status).toBe(1);
  expect(readdirSync(folder).filter(name => name.startsWith("procyon-open-"))).toEqual([]);
});

/** Runs SQL on a database file in the test's folder, as another program would. */
function write(sql: string) {
  const { status, stderr } = spawnSync("bun", ["-e", `new (require("bun:sqlite").Database)(process.argv[1]).run(process.argv[2])`, join(folder, "lab.db"), sql], { encoding: "utf8" });
  expect(status, stderr).toBe(0);
}

test("a live database is asked for every answer, so a new row is there at once", async ({ page }) => {
  write(`CREATE TABLE marker (id INTEGER PRIMARY KEY, name TEXT); CREATE TABLE antibody (id INTEGER PRIMARY KEY, name TEXT, target_id INTEGER REFERENCES marker(id));
    INSERT INTO marker VALUES (1, 'CD3'), (2, 'CD4'); INSERT INTO antibody VALUES (1, 'Anti-CD3', 1)`);
  const opened = new Opened("--live", "sqlite:" + join(folder, "lab.db"));
  await page.goto(await opened.first());
  await expect(page.getByRole("button", { name: /^Live/ })).toBeVisible();
  // Query languages need released data, so nobody is offered them here.
  await expect(page.getByRole("button", { name: "Query" })).toHaveCount(0);
  await find(page, "anti-cd3", /^Anti-CD3/);
  await page.getByRole("main").getByRole("button", { name: /Target/ }).click();
  await expect(page.locator(".detail-line")).toContainText("2 records, 1 link");
  await page.getByLabel("Search records, classes and relationships").fill("anti-cd4");
  await expect(page.getByText("Nothing found.")).toBeVisible();
  write("INSERT INTO antibody VALUES (2, 'Anti-CD4', 2)");
  await find(page, "anti-cd4 ", /^Anti-CD4/);
  await expect(details(page).getByRole("heading", { name: "Anti-CD4" })).toBeVisible();

  // Numbers come from the database as well, and each opens the records behind it.
  await page.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: "Ask" }).click();
  const ask = page.getByLabel("In your own words"), answer = page.getByRole("region", { name: "Answer" });
  await ask.fill("How many antibodies per marker?");
  await ask.press("Enter");
  await expect(answer.getByRole("button", { name: "1 record, CD4" })).toBeVisible();
  write("INSERT INTO antibody VALUES (3, 'Another one', 2)");
  // The same question again gets the answer of now.
  await ask.press("Enter");
  await answer.getByRole("button", { name: "2 records, CD4" }).click();
  await expect(page.getByRole("dialog").getByRole("button", { name: "Another one" })).toBeVisible();
  await page.keyboard.press("Escape");
  await ask.fill("Where are the markers?");
  await ask.press("Enter");
  await expect(answer).toContainText("There is no map, because these records have no coordinates and link to none that have.");
  // Nothing was copied, so there is nothing to delete.
  expect(readdirSync(folder).filter(name => name.startsWith("procyon-open-"))).toEqual([]);
  expect(await opened.stop()).toBe(0);
});

test("tables from a spreadsheet and a database open the same way, linked to each other", async ({ page }) => {
  writeFileSync(join(folder, "markers.csv"), "id,name,gene\n1,CD3,CD3E\n2,CD4,CD4\n");
  writeFileSync(join(folder, "cell_types.csv"), "id,name,markers\nCT-1,T cell,CD3\nCT-2,Helper T cell,CD3|CD4\n");
  write("CREATE TABLE suppliers (id INTEGER PRIMARY KEY, name TEXT, password TEXT); INSERT INTO suppliers VALUES (7, 'Example Antibodies', 'hidden')");
  const opened = new Opened(join(folder, "markers.csv"), join(folder, "cell_types.csv"), "sqlite:" + join(folder, "lab.db"));
  await page.goto(await opened.first());
  await find(page, "helper", /^Helper T cell/);
  await page.getByRole("main").getByRole("button", { name: /Markers/ }).click();
  await expect(page.locator(".detail-line")).toContainText("3 records, 2 links");
  await find(page, "example antibodies", /^Example Antibodies/);
  await expect(details(page)).not.toContainText("hidden");
  expect(opened.output).not.toContain("hidden");
  expect(await opened.stop()).toBe(0);
  expect(readdirSync(folder).filter(name => name.startsWith("procyon-open-"))).toEqual([]);
});

test("a rule brings a table and an ontology together, and each fact still names its own source", async ({ page }) => {
  const markers = (more = "") => { writeFileSync(join(folder, "markers.csv"), "id,name,gene\n1,CD3 epsilon,CD3E\n2,CD4,CD4\n" + more); };
  markers();
  writeFileSync(join(folder, "cells.ttl"), `@prefix : <https://example.org/cells#> . @prefix owl: <http://www.w3.org/2002/07/owl#> . @prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
    <https://example.org/cells> a owl:Ontology ; rdfs:label "Cells of a textbook" ; owl:versionInfo "3" . :expresses a owl:ObjectProperty ; rdfs:label "Expresses" .
    :T a :Cell ; rdfs:label "T cell" ; :expresses :Epsilon . :Epsilon a :Molecule ; rdfs:label "Epsilon chain" ; :symbol "CD3E" .`);
  writeFileSync(join(folder, "both.rules"), `PREFIX : <https://example.org/cells#> PREFIX table: <https://example.org/tables/terms#>
    RULE "Cells that carry a marker" "A cell that expresses a molecule carries each marker with the same gene."
    IF { ?cell :expresses ?molecule . ?molecule :symbol ?gene . ?marker table:markers_gene ?gene } THEN { ?cell :expresses ?marker }`);
  const opened = new Opened(...["markers.csv", "cells.ttl", "both.rules"].map(name => join(folder, name)), "--every", "1s");
  await page.goto(await opened.first());
  await expect(page.getByRole("banner")).toContainText("markers and 1 more");

  await find(page, "t cell", /^T cell/);
  await page.getByRole("main").getByRole("button", { name: /Expresses/ }).click();
  await expect(page.locator(".detail-line")).toContainText("3 records, 2 links");
  await page.getByRole("button", { name: "Table" }).click();
  const row = (name: string) => page.getByRole("row", { name: new RegExp(`^T cell Expresses ${name}`) });
  await expect(row("Epsilon chain")).toContainText(/Original\s*Cells of a textbook, version 3$/);
  await expect(row("CD3 epsilon")).toContainText(/Calculated\s*Why\?\s*Calculated by Procyon$/);
  await row("CD3 epsilon").getByRole("button", { name: "Why?" }).click();
  await expect(details(page).getByRole("listitem")).toContainText([/^T cell\s+Expresses\s+Epsilon chain.*Cells of a textbook, version 3/, /^Epsilon chain\s+Symbol\s+CD3E.*Cells of a textbook, version 3/, /^CD3 epsilon\s+Gene\s+CD3E.*markers, version 20/]);

  // Whoever wants to see one source finds what it says, and not what only links to it.
  const search = page.getByRole("complementary", { name: "Search" });
  await page.getByLabel("Search records, classes and relationships").fill("");
  await search.getByRole("button", { name: "Filters" }).click();
  await search.getByLabel("Source").selectOption("markers");
  await expect(search.getByRole("status").first()).toHaveText("2 results");
  await search.getByLabel("Source").selectOption("Cells of a textbook");
  await expect(search.getByRole("status").first()).toHaveText("2 results");
  await page.getByTitle("About this data").click();
  await expect(page.getByRole("dialog").getByRole("heading", { level: 3 })).toHaveText(["Definitions", "Cells of a textbook", "markers", "Calculated by Procyon"]);
  await page.keyboard.press("Escape");

  // Only the table changes. The ontology keeps its version, and what follows from both is new.
  markers("3,CD3 antigen,CD3E\n");
  await expect.poll(() => opened.output, { timeout: 20_000 }).toContain("There is something new.");
  await search.getByRole("button", { name: "Clear filters" }).click();
  await find(page, "t cell", /^T cell/);
  await page.getByRole("button", { name: "Update" }).click();
  await find(page, "t cell ", /^T cell/);
  await details(page).getByText("What changed since the last version").click();
  await expect(details(page).locator(".changes").getByRole("listitem")).toHaveText("Added T cell → Expresses → CD3 antigen Calculated Calculated by Procyon");
  await expect(details(page).locator(".changes .hint")).toHaveText(/^Compared with Cells of a textbook version 3, markers version [\d.-]+\.$/);
});

test("what is read again shows up by itself, and a mistake in a file changes nothing", async ({ page }) => {
  const save = (...rows: string[]) => { writeFileSync(join(folder, "cells.csv"), ["name,origin", ...rows, ""].join("\n")); };
  save("Th1 cell,Blood", "Mast cell,Skin");
  const opened = new Opened(join(folder, "cells.csv"), "--every", "1s");
  await page.goto(await opened.first());
  await find(page, "mast", /^Mast cell/);
  const news = page.getByText("Your data has been updated since you opened it.");

  save("Th1 cell,Blood", "Mast cell,Gut", "Plasma cell,Bone marrow");
  await expect.poll(() => opened.output, { timeout: 20_000 }).toContain("There is something new.");
  // The page looks once a minute, and notices sooner when someone does anything.
  await find(page, "th1", /^Th1 cell/);
  await expect(news).toBeVisible();
  await page.getByRole("button", { name: "Update" }).click();
  await expect(news).toHaveCount(0);
  await find(page, "mast", /^Mast cell/);
  await expect(details(page)).toContainText("Gut");
  await details(page).getByText("What changed since the last version").click();
  await expect(details(page).locator(".changes")).toContainText("Skin");
  await find(page, "plasma", /^Plasma cell/);

  // A file that can't be read is reported once, and readers never notice.
  save("Th1 cell,Blood", "\"Mast cell");
  await expect.poll(() => opened.output, { timeout: 20_000 }).toContain("cells.csv: a quotation mark is never closed. What was read before stays.");
  await expect(details(page)).toContainText("Bone marrow");
  await expect(news).toHaveCount(0);
  save("Th1 cell,Blood", "Mast cell,Gut", "Plasma cell,Bone marrow");
  await expect.poll(() => opened.output, { timeout: 20_000 }).toContain("Everything can be read again, and nothing is new.");
});

test("a database that is read again shows new rows, and what someone changes in the mapping", async ({ page }) => {
  write("CREATE TABLE marker (id INTEGER PRIMARY KEY, name TEXT); INSERT INTO marker VALUES (1, 'CD3')");
  const address = "sqlite:" + join(folder, "lab.db"), mapping = join(folder, "mapping.json");
  const call = (label: string) => { writeFileSync(mapping, readFileSync(mapping, "utf8").replace(/"label": "[^"]*"/, `"label": "${label}"`)); };
  const hasNews = async (opened: Opened) => { await expect.poll(() => opened.output, { timeout: 20_000 }).toContain("There is something new."); };
  const guessed = new Opened(address, "--write-mapping", mapping, "--every", "1s");
  await guessed.first();
  call("Surface marker");
  write("INSERT INTO marker VALUES (2, 'CD4')");
  await hasNews(guessed);
  // The file is written once, so nobody loses what they changed in it.
  expect(readFileSync(mapping, "utf8")).toContain("Surface marker");
  await guessed.stop();

  const opened = new Opened(address, "--mapping", mapping, "--every", "1s");
  await page.goto(await opened.first());
  await find(page, "cd4", /^CD4 Surface marker/);
  call("Molecule");
  await hasNews(opened);
  await find(page, "cd3", /^CD3/);
  await page.getByRole("button", { name: "Update" }).click();
  await find(page, "cd4", /^CD4 Molecule/);
});

test("two ontologies can be open at once, and neither signs the other out", async ({ page }) => {
  const file = join(folder, "classes.ttl");
  writeFileSync(file, `@prefix : <https://example.org/x#> . @prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
    :Tree a rdfs:Class ; rdfs:label "Tree" . :Oak a rdfs:Class ; rdfs:label "Oak" ; rdfs:subClassOf :Tree .`);
  const first = new Opened("examples/immunology.ttl"), one = await first.first();
  const second = new Opened(file), two = await second.first();
  expect(new URL(one).port).not.toBe(new URL(two).port);
  await page.goto(one);
  await expect(page.getByRole("heading", { name: "What are you looking for?" })).toBeVisible();
  const other = await page.context().newPage();
  await other.goto(two);
  // This file has no instances, so its classes are on the graph.
  await find(other, "oak", /^Oak/);
  await other.getByRole("main").getByRole("button", { name: /Kind of/ }).click();
  await expect(other.locator(".detail-line")).toContainText("2 records, 1 link");
  await page.reload();
  await expect(page.getByRole("heading", { name: "What are you looking for?" })).toBeVisible();
  await Promise.all([first.stop(), second.stop()]);
});

test("what can't be opened says why, without a server and without files", () => {
  const run = (args: string[], more = {}) => spawnSync("bun", ["server/open.ts", ...args], { env: { ...env, ...more } as NodeJS.ProcessEnv, encoding: "utf8" });
  for (const [args, more, message] of [
    [[], {}, "Name at least one file or database"], [["package.json"], {}, "package.json: holds no statements"], [["missing.owl"], {}, "missing.owl: cannot be read"],
    [["examples/immunology.ttl"], { PROCYON_ORIGIN: "https://explorer.example.org" }, "beside settings for a real deployment"],
    [["examples/immunology.ttl"], { NODE_ENV: "production" }, "in production"],
    [["examples/immunology.ttl", "--every"], {}, "--every needs a time, such as 30s, 5m or 2h"], [["--every", "0m", "examples/immunology.ttl"], {}, "--every needs a time"],
    [["--live", "sqlite:lab.db", "--every", "5m"], {}, "--live already asks for every answer"],
  ] as const) {
    const { status, stderr, stdout } = run([...args], more);
    expect(status).toBe(1);
    expect(stderr).toContain(message);
    expect(stdout).not.toContain("http:");
  }
  expect(readdirSync(folder)).toEqual([]);
});
