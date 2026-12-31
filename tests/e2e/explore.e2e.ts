/** Explore from the first page on: one search, what is on the graph beside it, and details only when there are any. */
import type { Page } from "@playwright/test";
import { expect, surveyTest, test } from "./demo";
import { details, find, graph, panel, readout, results, search, section } from "./parts";

const classes = (page: Page) => page.getByLabel("Class to look in");
const beside = (page: Page) => page.getByRole("complementary", { name: "Search and contents" });
const chosen = (page: Page) => classes(page).locator("option:checked");

test("the first page lists nothing until someone asks, and always shows what narrows a search down", async ({ page, as }) => {
  await as("Reader");
  await expect(page.getByRole("heading", { name: "What are you looking for?" })).toBeVisible();
  await expect(search(page)).toBeFocused();
  await expect(results(page)).toHaveCount(0);
  await expect(page.getByRole("complementary")).toHaveCount(0);

  await page.getByRole("button", { name: /^Target \d+ records$/ }).click();
  await expect(chosen(page)).toHaveText("Target (24)");
  await expect(results(page).getByRole("status").first()).toHaveText("24 records");
  // A name that only another class has: the page says why nothing is here, and offers to look further.
  await search(page).fill("receptor 008");
  await expect(results(page)).toContainText("No “Target” is called “receptor 008”.");
  await results(page).getByRole("button", { name: "Search all classes" }).click();
  await expect(chosen(page)).toHaveText("All classes");
  await expect(results(page).getByRole("button", { name: /^Receptor 008/ })).toBeVisible();

  // Someone who types the name of a class can have all of its records.
  await search(page).fill("target");
  await results(page).getByRole("button", { name: "All 24 records of Target" }).click();
  await expect(chosen(page)).toHaveText("Target (24)");
  await expect(search(page)).toHaveValue("");
  await results(page).getByRole("button", { name: "Clear search" }).click();
  await expect(chosen(page)).toHaveText("All classes");
  await expect(results(page)).toHaveCount(0);

  await search(page).fill("nothing has this name");
  await results(page).getByRole("button", { name: "Look in the definitions" }).click();
  await expect(section(page, "Definitions")).toHaveAttribute("aria-current", "page");
  const terms = page.getByLabel("Find classes, links and rules");
  await expect(terms).toHaveValue("nothing has this name");
  // Whoever comes by the header starts anew.
  await section(page, "Explore").click();
  await section(page, "Definitions").click();
  await expect(terms).toHaveValue("");
});

test("classes that two sources share can be opened for each of them, and for both", async ({ page, as }) => {
  await as("Reviewer");
  const [a, b] = ["Record set A", "Record set B"].map(name => page.getByRole("region", { name, exact: true }));
  await expect(a.getByRole("button", { name: /^Receptor / })).toBeVisible();
  await b.getByRole("button", { name: /^Receptor / }).click();
  const source = page.getByLabel("Source", { exact: true });
  await expect(source).toHaveValue("Record set B");
  await expect(results(page).getByRole("button", { name: /^Receptor 027/ })).toBeVisible();
  await expect(results(page).getByRole("button", { name: /^Receptor 001/ })).toHaveCount(0);
  // The source came with the class, so it goes with it too.
  await classes(page).selectOption("");
  await expect(source).toHaveValue("");
});

test("a record alone shows what it can be followed along, and one key puts it on the graph", async ({ page, as }) => {
  await as("Reader");
  await find(page, "target 014");
  await expect(readout(page)).toHaveText("Choose what to follow. Nothing is loaded until you do.");
  const canvas = graph(page, "1 record and 0 links");
  await canvas.focus();
  await page.keyboard.press("ArrowUp");
  await expect(readout(page)).toHaveText(/· \d+ records?\. Select to add /);
  const [, records] = /· (\d+)/.exec(await readout(page).innerText())!;
  await page.keyboard.press("Enter");
  const added = Math.min(Number(records), 25);
  await expect(graph(page, `${added + 1} records and ${added} link${added === 1 ? "" : "s"}`)).toBeVisible();
});

test("what is on the graph is listed by class, and a class can be hidden without losing anything", async ({ page, as }) => {
  await as("Reader");
  await page.getByRole("button", { name: /Try Target 014/ }).click();
  await details(page).getByRole("button", { name: /^Includes peptide/ }).click();
  await expect(beside(page)).toContainText("2 records, 1 link");
  // The list and the graph show the same selection.
  await beside(page).getByRole("button", { name: "Peptide 042" }).click();
  await expect(details(page).getByRole("heading", { name: "Peptide 042" })).toBeVisible();
  await expect(beside(page).getByRole("button", { name: "Peptide 042" })).toHaveAttribute("aria-current", "true");

  await beside(page).getByRole("button", { name: "Hide Peptide" }).click();
  await expect(beside(page).getByRole("button", { name: "Show Peptide" })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Table", exact: true }).click();
  await expect(page.getByRole("table", { name: "2 records" })).toContainText("Peptide 042");
});

test("starting over and starting elsewhere can both be taken back", async ({ page, as }) => {
  await as("Reader");
  await page.getByRole("button", { name: /Try Target 014/ }).click();
  await details(page).getByRole("button", { name: /^Includes peptide/ }).click();
  await page.getByRole("button", { name: "Start over" }).click();
  await expect(page.getByRole("heading", { name: "What are you looking for?" })).toBeVisible();
  await page.getByRole("button", { name: "Back to your graph" }).click();
  await expect(graph(page, "2 records and 1 link")).toBeVisible();

  await find(page, "receptor 008");
  await expect(graph(page, "1 record and 0 links")).toBeVisible();
  const said = page.getByRole("main").getByRole("status");
  await expect(said).toContainText("A new graph starts from Receptor 008.");
  await said.getByRole("button", { name: "Back to the last one" }).click();
  await expect(graph(page, "2 records and 1 link")).toBeVisible();
});

test("both panels make room for the graph, and come back when they are needed", async ({ page, as }) => {
  await as("Reader");
  await page.getByRole("button", { name: /Try Target 014/ }).click();
  const width = async () => (await page.locator(".canvas").boundingBox())!.width;
  const narrow = await width();
  await page.getByRole("button", { name: "Hide the search and what is on the graph" }).click();
  await expect(beside(page)).toHaveCount(0);
  await details(page).getByRole("button", { name: "Close details" }).click();
  await expect(details(page)).toHaveCount(0);
  expect(await width()).toBeGreaterThan(narrow + 500);
  // One key leads back to the search, and one click on the graph to the details.
  await page.keyboard.press("/");
  await expect(search(page)).toBeFocused();
  await graph(page, "1 record and 0 links").focus();
  await page.keyboard.press("Enter");
  await expect(details(page).getByRole("heading", { name: "Target 014" })).toBeVisible();
});

/** How large things are drawn, and where on the screen. The canvas is one picture, so only the library that draws it knows. */
const view = (page: Page) => page.getByRole("application").evaluate(element => {
  const { cy } = (element as unknown as { _cyreg: { cy: { zoom(): number; pan(): { x: number } } } })._cyreg;
  return { zoom: cy.zoom(), left: cy.pan().x + element.getBoundingClientRect().left };
});

test("whoever has zoomed in stays there when a panel opens or closes, and a click beside the records closes the details", async ({ page, as }) => {
  await as("Reader");
  await page.getByRole("button", { name: /Try Target 014/ }).click();
  await details(page).getByRole("button", { name: /^Recorded receptor link/ }).click();
  await expect(graph(page, "26 records and 25 links")).toBeVisible();
  await page.waitForTimeout(600);
  for (let i = 0; i < 3; i++) await page.getByRole("button", { name: "Zoom in" }).click();
  const before = await view(page);
  const box = (await page.getByRole("application").boundingBox())!;
  await page.getByRole("button", { name: /^Hide the search/ }).click();
  await expect.poll(async () => (await view(page)).left).toBeCloseTo(before.left, 0);
  // Far out there is nothing but the ground.
  await page.getByRole("application").evaluate(element => (element as unknown as { _cyreg: { cy: { panBy(by: { x: number; y: number }): void } } })._cyreg.cy.panBy({ x: 3000, y: 0 }));
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(details(page)).toHaveCount(0);
  const after = await view(page);
  expect(after.zoom).toBe(before.zoom);
  expect(after.left).toBeCloseTo(before.left + 3000, 0);
  // What someone chooses in the list comes into view.
  await page.getByRole("button", { name: /^Show the search/ }).click();
  await beside(page).getByRole("button", { name: /^Receptor/ }).first().click();
  await beside(page).getByRole("button", { name: "Receptor 013" }).click();
  await expect.poll(async () => (await view(page)).left).toBeLessThan(before.left + 1500);
  expect((await view(page)).zoom).toBe(before.zoom);
  await details(page).getByRole("button", { name: "Close details" }).click();
  await page.getByRole("button", { name: "Show everything" }).click();
  await expect.poll(async () => (await view(page)).zoom).toBeLessThan(before.zoom);

  // The same with the keyboard: Escape leaves the record first, and then closes its details.
  await page.getByRole("application").focus();
  await page.keyboard.press("Enter");
  await expect(details(page)).toBeVisible();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Escape");
  await expect(details(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(details(page)).toHaveCount(0);
});

test("a record stays where someone drags it", async ({ page, as }) => {
  await as("Reader");
  await page.getByRole("button", { name: /Try Target 014/ }).click();
  await details(page).getByRole("button", { name: /^Includes peptide/ }).click();
  const canvas = graph(page, "2 records and 1 link");
  await expect(canvas).toBeVisible();
  /** The canvas is one picture, so only the library that draws it knows where things are. */
  const at = () => canvas.evaluate(element => {
    const { cy } = (element as unknown as { _cyreg: { cy: { getElementById(id: string): { renderedPosition(): { x: number; y: number } } } } })._cyreg;
    return cy.getElementById("n:target014").renderedPosition();
  });
  await page.waitForTimeout(600);
  const [box, before] = [(await canvas.boundingBox())!, await at()];
  await page.mouse.move(box.x + before.x, box.y + before.y);
  await page.mouse.down();
  await page.mouse.move(box.x + before.x + 90, box.y + before.y + 60, { steps: 6 });
  await page.mouse.up();
  await page.getByRole("button", { name: "Save view" }).click();
  const [request] = await Promise.all([page.waitForRequest(/views\/save/), page.getByRole("button", { name: "Save for me" }).click()]);
  const { target014: [x, y] } = (request.postDataJSON() as { view: { positions: Record<string, [number, number]> } }).view.positions;
  expect(x).toBeGreaterThan(50);
  expect(y).toBeGreaterThan(30);
});

surveyTest("on a phone the picture, the search and the details take turns", async ({ page, as }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await as("Reader");
  await find(page, "Basel");
  await expect(graph(page, "1 record and 0 links")).toBeVisible();
  await panel(page, "Details").click();
  await details(page).getByRole("button", { name: /^Taken at/ }).first().click();
  await expect(graph(page, "13 records and 12 links")).toBeVisible();
  await panel(page, "Search").click();
  await results(page).getByRole("button", { name: "Clear search" }).click();
  await expect(beside(page)).toContainText("13 records, 12 links");
  // Without a selection there are no details to turn to.
  await panel(page, "Details").click();
  await details(page).getByRole("button", { name: "Close details" }).click();
  await expect(graph(page, "13 records and 12 links")).toBeVisible();
  await expect(panel(page, "Details")).toHaveCount(0);
});
