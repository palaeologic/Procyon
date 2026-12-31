/** The page of definitions: a list beside an endless canvas. Two files of the same field are open, and in the last tests a large one and a huge one. */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { card, details, graph, panel, readout, results, section, terms } from "./parts";
import { check } from "./rules";

const { NODE_ENV: _, ...env } = process.env;
let folder: string, server: ChildProcess, output = "";
const links = () => output.match(/http:\S+#code=\S+/g) ?? [];
const PREFIXES = `@prefix : <https://example.org/lab#> . @prefix owl: <http://www.w3.org/2002/07/owl#> . @prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
  <https://example.org/lab> a owl:Ontology ; rdfs:label "Teaching lab" ; owl:versionInfo "1" .\n`;
/** As much as a small lab writes down. Its "Cell type" isn't the one of the ontology, to which one of its links leads. */
const LAB = `${PREFIXES}
  :CellType a owl:Class ; rdfs:label "Cell type" ; rdfs:comment "A kind of cell that the lab has a tube of." . :Marker a owl:Class ; rdfs:label "Marker" . :Antibody a owl:Class ; rdfs:label "Antibody" .
  :carries a owl:ObjectProperty ; rdfs:label "Carries" ; rdfs:domain :CellType ; rdfs:range :Marker . :target a owl:ObjectProperty ; rdfs:label "Target" ; rdfs:domain :Antibody ; rdfs:range :Marker .
  :clone a owl:DatatypeProperty ; rdfs:label "Clone" ; rdfs:domain :Antibody . :recognises a owl:ObjectProperty ; rdfs:label "Recognises" ; rdfs:domain :Antibody ; rdfs:range <https://example.org/immunology#CellType> .
  :c1 a :CellType ; rdfs:label "Cells from blood" ; :carries :m1 . :m1 a :Marker ; rdfs:label "First marker" . :a1 a :Antibody ; rdfs:label "First antibody" ; :target :m1 ; :clone "EX-1" .`;
/** Classes below each other, ten to each, with one record each. One of them is linked. */
const kinds = (count: number) => `${PREFIXES}
  :C0 a owl:Class ; rdfs:label "Kind 0" . :Place a owl:Class ; rdfs:label "Place" . :p a :Place ; rdfs:label "Here" . :found a owl:ObjectProperty ; rdfs:label "Found at" ; rdfs:domain :C77 ; rdfs:range :Place .
  ${Array.from({ length: count }, (_, i) => `:C${i + 1} a owl:Class ; rdfs:label "Kind ${i + 1}" ; rdfs:subClassOf :C${Math.floor(i / 10)} . :r${i} a :C${i + 1} ; rdfs:label "Record ${i + 1}" .`).join("\n")}`;
/** One answer holds at most 2,000 classes and links. */
const HUGE = kinds(1000) + Array.from({ length: 1000 }, (_, i) => `:v${i} a owl:DatatypeProperty ; rdfs:label "Value ${i}" ; rdfs:domain :C${i} .`).join("\n");

async function start(...files: string[]) {
  output = "";
  server = spawn("bun", ["server/open.ts", ...files], { env: { ...env, TMPDIR: folder }, stdio: ["ignore", "pipe", "pipe"] });
  for (const stream of [server.stdout!, server.stderr!]) stream.on("data", (data: Buffer) => { output += data; });
  await expect.poll(() => links().length, { message: "It never printed a link", timeout: 20_000 }).toBeGreaterThan(0);
}
async function stop() {
  const ended = new Promise(resolve => server.once("exit", resolve));
  server.kill("SIGINT");
  await ended;
}
async function open(page: Page, shows = card(page, /./).first()) {
  const link = links().at(-1)!;
  await page.goto(link);
  await section(page, "Definitions").click();
  await expect(shows).toBeVisible();
  await expect.poll(() => links().at(-1)).not.toBe(link);
}
test.beforeAll(async () => {
  folder = mkdtempSync(join(tmpdir(), "procyon-definitions-test-"));
  writeFileSync(join(folder, "lab.ttl"), LAB);
  writeFileSync(join(folder, "large.ttl"), kinds(160));
  writeFileSync(join(folder, "huge.ttl"), HUGE);
  await start(join(folder, "lab.ttl"), "examples/immunology.ttl");
});
test.afterAll(async () => {
  await stop();
  rmSync(folder, { recursive: true });
});
// The checker is a script of its own, which the app's own policy would rightly refuse.
test.use({ bypassCSP: true, contextOptions: { reducedMotion: "reduce" } });

/** Where the canvas is, and how large everything on it. */
const view = (page: Page) => page.locator(".sheet").evaluate(element => { const { a, e, f } = new DOMMatrix(getComputedStyle(element).transform); return { zoom: a, x: e, y: f }; });
const canvas = (page: Page) => page.getByRole("application");
const tree = (page: Page) => page.getByRole("region", { name: "Classes" });
const row = (page: Page, name: string | RegExp) => tree(page).getByRole("button", { name });

test("each source has its tree and its frame, so two classes of the same name can be told apart", async ({ page }) => {
  await open(page);
  await expect(tree(page).getByRole("heading")).toHaveText(["Immunology, a teaching example", "Teaching lab"]);
  await expect(graph(page, "21 classes and 12 links")).toBeVisible();
  await expect(canvas(page).locator(".frame")).toHaveText(["Immunology, a teaching example", "Teaching lab"]);
  await expect(row(page, /^Cell type/)).toHaveCount(2);
  await row(page, "Cell type 1 records").click();
  await expect(details(page)).toContainText("Class · Teaching lab");
  await expect(details(page)).toContainText("A kind of cell that the lab has a tube of.");
  // What is in another source than the class itself says so.
  await row(page, /^Antibody 1/).click();
  await expect(details(page).getByRole("listitem")).toHaveText(["RecognisesCell typein Immunology, a teaching example", "TargetMarker1", "Clonetext"]);
  await terms(page).fill("cell type");
  await expect(row(page, /^Cell type/)).toHaveText([/Immunology, a teaching example/, /Teaching lab/]);

  // Narrower classes are below their broader one, and can be folded away.
  await page.getByRole("button", { name: "Clear search" }).click();
  await expect(row(page, /^T cell/)).toBeVisible();
  await tree(page).getByRole("button", { name: "Kinds of Lymphoid cell" }).click();
  await expect(row(page, /^T cell/)).toHaveCount(0);
});

test("what is selected in one place is selected in the other, and closing the details shows everything again", async ({ page }) => {
  await open(page);
  const faded = canvas(page).locator(".class-card.faded"), before = await view(page);
  await card(page, "Secreted molecule").click();
  await expect(details(page).getByRole("heading", { name: "Secreted molecule" })).toBeVisible();
  await expect(row(page, /^Secreted molecule/)).toHaveAttribute("aria-current", "true");
  // Itself, the broader class, two narrower ones, and the one it is linked to.
  await expect(canvas(page).locator(".class-card.marked")).toHaveText(["Antibody\nclass", "Cell type", "Cytokine", "Molecule", "Secreted\nmolecule"]);
  await expect(faded).toHaveCount(16);

  // Everything that the details name opens, and they lead back.
  await details(page).getByRole("button", { name: "Secretes" }).click();
  await expect(canvas(page).locator(".link-name.chosen")).toHaveText("Secretes");
  await expect(page.getByRole("region", { name: "Links and attributes" }).getByRole("button", { name: /^Secretes/ })).toHaveAttribute("aria-current", "true");
  await expect(details(page)).toContainText(/From\s*Cell type/);
  await expect(details(page)).toContainText(/Opposite of\s*Secreted by/);
  await details(page).getByRole("button", { name: "Back" }).click();
  await expect(details(page).getByRole("heading", { name: "Secreted molecule" })).toBeVisible();

  // A link that doesn't say where it is, is where the broader one is.
  await terms(page).fill("inhibits");
  await page.keyboard.press("Enter");
  await expect(details(page)).toContainText("This follows from the broader link.");
  await expect(canvas(page).locator(".link-name.chosen")).toHaveText("Acts on");
  await page.getByRole("button", { name: "Close details" }).click();
  await expect(details(page)).toHaveCount(0);
  await expect(faded).toHaveCount(0);
  expect(await view(page)).toEqual(before);

  // A click beside everything closes them too.
  await card(page, "Interleukin").click();
  await expect(faded).not.toHaveCount(0);
  await canvas(page).locator(".frame").first().click({ position: { x: 8, y: 60 } });
  await expect(details(page)).toHaveCount(0);
  await expect(faded).toHaveCount(0);
});

test("the canvas zooms by wheel, button and key, moves by dragging, and keeps its view when the window changes", async ({ page }) => {
  await open(page);
  const whole = await view(page), area = (await canvas(page).boundingBox())!, middle = { x: area.x + area.width / 2, y: area.y + area.height / 2 };
  /** Which point of the drawing is under a point of the screen. */
  const under = ({ zoom, x, y }: typeof whole, at = middle) => [(at.x - area.x - x) / zoom, (at.y - area.y - y) / zoom].map(Math.round);
  await page.mouse.move(middle.x + 100, middle.y - 50);
  await page.mouse.wheel(0, -300);
  const close = await view(page), pointer = { x: middle.x + 100, y: middle.y - 50 };
  expect(close.zoom).toBeGreaterThan(whole.zoom * 1.5);
  expect(under(close, pointer)).toEqual(under(whole, pointer));
  await page.getByRole("button", { name: "Zoom out" }).click();
  expect((await view(page)).zoom).toBeCloseTo(close.zoom * 0.8);
  await canvas(page).focus();
  await page.keyboard.press("+");
  expect((await view(page)).zoom).toBeCloseTo(close.zoom);

  // Dragging moves it, wherever it begins, and selects nothing.
  const some = (await card(page, "Cell type").first().boundingBox())!;
  await page.mouse.move(some.x + 20, some.y + 20);
  await page.mouse.down();
  await page.mouse.move(some.x - 400, some.y + 320, { steps: 5 });
  await page.mouse.up();
  const moved = await view(page);
  expect([moved.x, moved.y].map(Math.round)).toEqual([close.x - 420, close.y + 300].map(Math.round));
  await expect(details(page)).toHaveCount(0);

  // Another window, or a folded list, moves nothing on the screen.
  const place = async () => Object.values((await card(page, "Cell type").first().boundingBox())!).map(Math.round), before = await place();
  await page.setViewportSize({ width: 1100, height: 700 });
  await expect.poll(place).toEqual(before);
  await page.getByRole("button", { name: /^Hide the list/ }).click();
  await expect(tree(page)).toHaveCount(0);
  await expect.poll(place).toEqual(before);
  await page.getByRole("button", { name: /^Show the list/ }).click();
  await expect.poll(place).toEqual(before);
  // Selecting in the list only moves it as far as it takes.
  await row(page, /^Progenitor cell/).click();
  await expect(card(page, "Progenitor cell")).toBeInViewport({ ratio: 0.99 });
  expect((await view(page)).zoom).toBeCloseTo(moved.zoom);
  await page.getByRole("button", { name: "Close details" }).click();
  await page.getByRole("button", { name: "Show everything" }).click();
  await view(page);
  for (const one of await card(page, /./).all()) await expect(one).toBeInViewport({ ratio: 0.99 });
});

test("a search finds classes, links, attributes and rules, and a key leads to it from anywhere", async ({ page }) => {
  await open(page);
  await canvas(page).focus();
  await page.keyboard.press("/");
  await expect(terms(page)).toBeFocused();
  await page.keyboard.type("CELL");
  await expect(page.getByRole("status").filter({ hasText: "found" })).toHaveText(/^\d+ found$/);
  await expect(row(page, /./).first()).toHaveText(/^Cell type/);
  await expect(page.getByRole("region", { name: "Rules" }).getByRole("button", { name: /^Definition of T cell/ }).first()).toBeVisible();
  await terms(page).fill("crosses");
  await expect(page.getByRole("region", { name: "Links and attributes" }).getByRole("button")).toHaveText([/^Crosses the placenta\s*Antibody class · text/]);
  await expect(tree(page)).toHaveCount(0);
  await terms(page).fill("nothing like this");
  await expect(page.getByText("Check the spelling, or try a part of the name.")).toBeVisible();
  await page.getByRole("button", { name: "Clear search" }).click();
  await expect(row(page, /^Molecule/)).toBeVisible();

  // The rules come page by page, and only when someone wants to see them.
  await page.getByRole("button", { name: /^Rules/ }).click();
  await page.getByRole("region", { name: "Rules" }).getByRole("button", { name: /^Definition of Antigen-presenting cell/ }).last().click();
  await expect(details(page)).toContainText(/What it adds\s*Antigen-presenting cell/);
});

test("everything works without a mouse", async ({ page }) => {
  await open(page);
  await canvas(page).focus();
  await page.keyboard.press("ArrowDown");
  const said = page.locator("[aria-live=polite]"), first = await said.innerText();
  expect(first).toMatch(/ · /);
  await page.keyboard.press("ArrowRight");
  await expect(said).not.toHaveText(first);
  await expect(readout(page)).toHaveText(await said.innerText());
  await row(page, /^Secreted molecule/).click();
  await canvas(page).focus();
  await page.keyboard.press("Shift+ArrowRight");
  await expect(said).toHaveText(/^.+ → .+ → .+/);
  const name = (await said.innerText()).split(" → ")[1];
  await page.keyboard.press("Enter");
  await expect(details(page).getByRole("heading", { level: 2 })).toHaveText(name);
  await page.keyboard.press("Escape");
  await expect(details(page)).toHaveCount(0);
  await page.keyboard.press("0");

  // In the tree, arrows go up and down, open and close.
  await row(page, /^T cell/).focus();
  await page.keyboard.press("ArrowLeft");
  await expect(row(page, /^CD4 T cell/)).toHaveCount(0);
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowDown");
  await expect(row(page, /^CD4 T cell/)).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(row(page, /^T cell/)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(details(page).getByRole("heading", { name: "T cell" })).toBeVisible();
});

test("a class leads to its records", async ({ page }) => {
  await open(page);
  await card(page, "Interleukin").click();
  await details(page).getByRole("button", { name: "Browse 10 records" }).click();
  await expect(results(page).getByRole("status").first()).toHaveText("10 records");
  await expect(results(page)).toContainText("Interleukin-2");
});

for (const colorScheme of ["light", "dark"] as const) test(`the page passes the automated rules in ${colorScheme}`, async ({ page }) => {
  await page.emulateMedia({ colorScheme });
  await open(page);
  await check(page, "definitions");
  await card(page, "Secreted molecule").click();
  await expect(details(page)).toContainText("Links to it");
  await check(page, "a class");
  await canvas(page).getByRole("button", { name: "Expresses" }).click();
  await expect(details(page)).toContainText("Rules that add it");
  await page.getByRole("button", { name: "Moving around" }).click();
  await check(page, "a link, and the help");
  await terms(page).fill("cell");
  await expect(page.getByRole("region", { name: "Rules" })).toBeVisible();
  await check(page, "what a search found");
});

test("on a phone the list and the graph take turns, and details come from below", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await open(page);
  const wide = () => page.evaluate(() => document.documentElement.scrollWidth);
  expect(await wide()).toBeLessThanOrEqual(320);
  await expect(tree(page)).toBeHidden();
  await panel(page, "List").click();
  await expect(canvas(page)).toBeHidden();
  await row(page, /^Lymphoid cell/).click();
  await expect(details(page)).toContainText("Lymphoid cell");
  // It can still be seen and pressed in the little that is left of the list.
  await row(page, /^Lymphoid cell/).click({ trial: true, timeout: 2000 });
  expect(await wide()).toBeLessThanOrEqual(320);
  await panel(page, "Graph").click();
  await expect(card(page, "Lymphoid cell")).toBeInViewport({ ratio: 0.99 });
  expect((await card(page, "Lymphoid cell").boundingBox())!.y).toBeLessThan((await details(page).boundingBox())!.y - 20);
  expect(await wide()).toBeLessThanOrEqual(320);
});

test("fingers move the canvas, and two of them zoom around the place between them", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 780 });
  await open(page);
  const before = await view(page), area = (await canvas(page).boundingBox())!, fingers = await page.context().newCDPSession(page);
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", ...points: number[][]) => fingers.send("Input.dispatchTouchEvent", { type, touchPoints: points.map(([x, y], id) => ({ x: area.x + x, y: area.y + y, id })) });
  await touch("touchStart", [150, 200]);
  for (let step = 1; step <= 5; step++) await touch("touchMove", [150 + step * 8, 200 + step * 20]);
  await touch("touchEnd");
  const moved = await view(page);
  expect(moved).toEqual({ zoom: before.zoom, x: expect.closeTo(before.x + 40, 0), y: expect.closeTo(before.y + 100, 0) });

  await touch("touchStart", [150, 300]);
  await touch("touchStart", [150, 300], [250, 300]);
  for (let step = 1; step <= 5; step++) await touch("touchMove", [150 - step * 10, 300], [250 + step * 10, 300]);
  await touch("touchEnd");
  const close = await view(page);
  expect(close.zoom).toBeCloseTo(moved.zoom * 2);
  expect((200 - close.x) / close.zoom).toBeCloseTo((200 - moved.x) / moved.zoom, 0);
  // Neither of them has selected anything, and the page itself hasn't zoomed.
  await expect(details(page)).toHaveCount(0);
  expect(await page.evaluate(() => window.visualViewport!.scale)).toBe(1);
});

test("a large ontology shows its largest classes first, and around any other one what belongs to it", async ({ page }) => {
  await stop();
  await start(join(folder, "large.ttl"));
  await open(page);
  await expect(graph(page, "40 classes and 0 links")).toBeVisible();
  // Only lines that are drawn are explained.
  await expect(page.locator(".legend")).toHaveText(["Kind of"]);
  await expect(page.getByRole("main")).toContainText("The 40 classes with the most records, of 162. Select any class to see what is around it.");
  await expect(card(page, "Kind 0")).toBeVisible();
  await expect(card(page, "Kind 77")).toHaveCount(0);
  // Only the first levels are open.
  await expect(row(page, /^Kind 77 /)).toHaveCount(0);

  await terms(page).fill("kind 77");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Around Kind 77" })).toBeVisible();
  await expect(graph(page, "3 classes and 1 link")).toBeVisible();
  await expect(page.locator(".legend")).toHaveText(["Kind of", "Link"]);
  await expect(card(page, /./)).toHaveText(["Kind 7", "Kind 77", "Place"]);
  await card(page, "Kind 7").click();
  await expect(card(page, /./)).toHaveCount(12);
  await page.getByRole("button", { name: "Clear search" }).click();
  await expect(row(page, /^Kind 7 /)).toHaveAttribute("aria-current", "true");
  await page.getByRole("button", { name: "Show the overview" }).click();
  await expect(graph(page, "40 classes and 0 links")).toBeVisible();
  await expect(details(page)).toHaveCount(0);
});

test("an ontology that is too large for a drawing can still be searched and read", async ({ page }) => {
  await stop();
  await start(join(folder, "huge.ttl"));
  await open(page, page.getByText("There are too many classes and links here to draw them"));
  await expect(row(page, "Kind 0 1,000 records")).toBeVisible();
  await page.keyboard.press("/");
  await expect(terms(page)).toBeFocused();
  await page.keyboard.type("kind 77");
  await expect(page.getByRole("status").filter({ hasText: "found" })).toHaveText("11 found");
  await page.keyboard.press("Enter");
  await expect(row(page, "Kind 77 11 records")).toHaveAttribute("aria-current", "true");
  await expect(details(page).getByRole("heading")).toHaveText(["Kind 77", "Kind of", "Kinds of it", "Links from it"]);
  await expect(details(page).locator("section").first()).toHaveText("Kind of" + "Kind 7" + "111");
  await check(page, "a huge ontology");
  await page.setViewportSize({ width: 320, height: 640 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await details(page).getByRole("button", { name: "Found at" }).click();
  await expect(details(page)).toContainText(/From\s*Kind 77.*To\s*Place/s);
});
