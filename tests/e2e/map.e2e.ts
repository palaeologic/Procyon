import type { Page } from "@playwright/test";
import { expect, surveyTest as test } from "./demo";
import { ask, details, find, graph, panel, question, reopen, section } from "./parts";

const map = (page: Page) => page.getByRole("application", { name: /^Map of/ });
const places = (page: Page) => page.getByRole("region", { name: "Places on the map" });
const mark = (page: Page, name: string | RegExp) => map(page).getByRole("button", { name });
const show = (page: Page) => page.getByRole("button", { name: "Map", exact: true });
async function findAll(page: Page, type: RegExp) {
  await section(page, "Ask").click();
  await reopen(page);
  const option = await page.getByLabel("Find", { exact: true }).locator("option", { hasText: type }).getAttribute("value");
  await page.getByLabel("Find", { exact: true }).selectOption(option);
  await page.getByRole("button", { name: "Find records" }).click();
}

test("records on the graph appear on a map, at the place of what they link to", async ({ page, as }) => {
  await as("Reader");
  await find(page, "Basel");
  await details(page).getByRole("button", { name: /^Taken at/ }).click();
  await show(page).click();
  await expect(map(page)).toHaveAccessibleName("Map of 2 places");
  await expect(places(page)).toContainText("12 records have no coordinates and are shown at the place of a record they link to. 1 record links to more than one place and is shown at each.");
  await expect(places(page).getByRole("row", { name: /Sample 007/ })).toContainText("Lisbon Taken at");

  // Selecting works as on the graph, and a new start leads back to it.
  await mark(page, "13 records, Basel").click();
  await places(page).getByRole("button", { name: "Sample 014" }).click();
  await expect(details(page).getByRole("heading", { name: "Sample 014" })).toBeVisible();
  await expect(page.locator(".map .detail-line")).toContainText("Basel · 13 records, linked by Taken at · 47.5596° N, 7.5886° E");
  await details(page).getByRole("button", { name: "Start from here" }).click();
  await expect(page.getByRole("button", { name: "Graph", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(graph(page, "1 record and 0 links")).toBeVisible();
});

test("the map is offered only when there is something to show on it", async ({ page, as }) => {
  await as("Reader");
  await find(page, "Passage 20");
  await details(page).getByRole("button", { name: /^Grown from/ }).first().click();
  await expect(graph(page, "2 records and 1 link")).toBeVisible();
  await expect(show(page)).toHaveCount(0);
  await findAll(page, /^Antibody/);
  await expect(page.getByRole("button", { name: "Count and compare" })).toBeVisible();
  await expect(show(page)).toHaveCount(0);
  await findAll(page, /^Site/);
  await expect(show(page)).toBeVisible();
});

test("a whole class is on the map, and what can't be is counted", async ({ page, as }) => {
  await as("Reader");
  await findAll(page, /^Site/);
  await show(page).click();
  await expect(map(page)).toHaveAccessibleName("Map of 14 places");
  await expect(places(page)).toContainText("2 records aren't on the map, because their coordinates are out of range, half missing or contradict each other.");
  await expect(places(page).getByRole("row")).toHaveCount(15);
  await places(page).getByRole("button", { name: "Reykjavík" }).click();
  await expect(details(page).getByRole("heading", { name: "Reykjavík" })).toBeVisible();
  // Whoever comes back finds the map again.
  await section(page, "Ask").click();
  await expect(map(page)).toBeInViewport();
});

test("it moves and zooms by mouse, wheel, buttons and touch, and says when it can't come closer", async ({ page, as }) => {
  await as("Reader");
  await findAll(page, /^Sample/);
  await show(page).click();
  await expect(mark(page, "23 records, Basel + 2 more")).toBeVisible();
  const where = async (name: string | RegExp) => (await mark(page, name).boundingBox())!;
  const [box, before] = [(await map(page).boundingBox())!, await where("2 records, Cape Town")];
  // Dragging moves everything along, also when it starts on a mark, and doesn't open that mark.
  await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
  await page.mouse.down();
  await page.mouse.move(before.x + 90, before.y - 40, { steps: 6 });
  await page.mouse.up();
  const after = await where("2 records, Cape Town");
  expect(after.x - before.x).toBeGreaterThan(50);
  await expect(places(page).getByRole("button", { name: "2 records", expanded: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Show every place" }).click();
  expect((await where("2 records, Cape Town")).x).toBeCloseTo(before.x, 0);

  // The map fills its place, so the wheel zooms at once. Where the page scrolls, it belongs to the page until someone uses the map.
  const scrolled = () => page.locator("#main").evaluate(main => main.scrollTop), scale = () => page.locator(".yardstick").innerText();
  const wide = await scale();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, -900);
  await expect.poll(scale).not.toBe(wide);
  await page.setViewportSize({ width: 800, height: 500 });
  await page.getByRole("button", { name: "Edit", exact: true }).focus();
  // The map shows every place again as soon as its size changes.
  const narrow = "5,000 km";
  await expect.poll(scale).toBe(narrow);
  const small = (await map(page).boundingBox())!;
  await page.mouse.move(small.x + small.width / 2, small.y + 40);
  await page.mouse.wheel(0, 200);
  await expect.poll(scrolled).toBeGreaterThan(0);
  expect(await scale()).toBe(narrow);
  await map(page).focus();
  await page.mouse.wheel(0, 300);
  await expect.poll(scale).not.toBe(narrow);
  await page.setViewportSize({ width: 1440, height: 900 });

  // Places that share a mark come apart, down to where the outline ends.
  await page.getByRole("button", { name: "Show every place" }).click();
  await mark(page, "23 records, Basel + 2 more").click();
  await expect(mark(page, "12 records, Basel")).toBeVisible();
  await expect(mark(page, "6 records, Zürich")).toBeVisible();
  for (let i = 0; i < 4; i++) await page.getByRole("button", { name: "Zoom in" }).click();
  await expect(page.getByText("This is as close as the map goes. It is for orientation, not for finding a street.")).toBeVisible();

  // Two fingers.
  await page.getByRole("button", { name: "Show every place" }).click();
  await map(page).evaluate((element, { x, y }) => {
    const send = (type: string, pointerId: number, dx: number) => element.dispatchEvent(new PointerEvent(type, { pointerId, bubbles: true, clientX: x + dx, clientY: y, pointerType: "touch" }));
    element.setPointerCapture = () => {};
    send("pointerdown", 1, -40);
    send("pointerdown", 2, 40);
    for (let dx = 40; dx <= 200; dx += 20) send("pointermove", 2, dx);
    send("pointerup", 1, -40);
    send("pointerup", 2, 200);
  }, { x: box.x + box.width / 2, y: box.y + box.height / 2 });
  await expect.poll(scale).not.toBe(wide);
});

test("everything works with the keyboard alone, and the table says the same", async ({ page, as }) => {
  await as("Reader");
  await findAll(page, /^Sample/);
  await show(page).click();
  await map(page).focus();
  const line = page.locator(".map .detail-line"), spoken = page.locator(".map [aria-live=polite]");
  await page.keyboard.press("ArrowDown");
  await expect(spoken).toContainText("Basel and 2 other places · 23 records. Select to come closer.");
  await page.keyboard.press("ArrowDown");
  await expect(line).toContainText("Porto and 1 other place · 23 records. Select to come closer.");
  await page.keyboard.press("ArrowDown");
  await expect(line).toContainText("Cape Town · 2 records, linked by Taken at · 33.9249° S, 18.4241° E");
  await page.keyboard.press("Enter");
  // The list opens beside the map, with the focus on it.
  const opened = places(page).getByRole("button", { name: "2 records", expanded: true });
  await expect(opened).toBeFocused();
  await expect(places(page).getByRole("listitem")).toHaveCount(2);
  const before = await page.locator(".yardstick").innerText();
  await map(page).focus();
  for (let i = 0; i < 3; i++) await page.keyboard.press("+");
  await expect(page.locator(".yardstick")).not.toHaveText(before);
  const at = async () => (await mark(page, "2 records, Cape Town").boundingBox())!.x;
  await page.keyboard.press("0");
  const x = await at();
  await page.keyboard.press("Shift+ArrowRight");
  expect(await at()).toBeLessThan(x - 50);
  // The same by button, for people who can neither drag nor press two keys.
  await page.getByRole("button", { name: "Moving around" }).click();
  await page.getByRole("group", { name: "Move the map" }).getByRole("button", { name: "Left" }).click();
  expect(await at()).toBeCloseTo(x, 0);
});

test("asking where records are leads to the map", async ({ page, as }) => {
  await as("Reader");
  await section(page, "Ask").click();
  await ask(page, "Where are the samples with status is stored?");
  await expect(map(page)).toBeVisible();
  await expect(question(page)).toHaveText("Sample records where Status is “stored”");
});

test("a place that only others may see is no place at all", async ({ page, as }) => {
  await as("Reviewer");
  await findAll(page, /^Sample/);
  await show(page).click();
  await expect(places(page).getByRole("row", { name: /Tromsø/ })).toBeVisible();
  await page.getByRole("button", { name: "Sign out" }).click();
  await as("Reader");
  await findAll(page, /^Sample/);
  await show(page).click();
  await expect(map(page)).toHaveAccessibleName("Map of 11 places");
  await expect(places(page)).toContainText("57 records have no coordinates");
  await expect(page.locator("body")).not.toContainText("Tromsø");
});

test("a saved view opens on the map again", async ({ page, as }) => {
  await as("Reader");
  await find(page, "Basel");
  await details(page).getByRole("button", { name: /^Taken at/ }).click();
  await show(page).click();
  await page.getByRole("button", { name: "Save view" }).click();
  await page.getByRole("button", { name: "Save for me" }).click();
  await expect(page.getByText("Saved. You can find it")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Graph", exact: true }).click();
  await section(page, "Saved views").click();
  await page.getByRole("row", { name: /Basel/ }).first().getByRole("button", { name: "Basel", exact: true }).click();
  await expect(map(page)).toHaveAccessibleName("Map of 2 places");
});

test("the map fits a 320 pixel wide screen, and its outline comes from this server", async ({ page, as }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const loaded: string[] = [];
  page.on("request", request => loaded.push(request.url()));
  await as("Reader");
  await findAll(page, /^Sample/);
  await show(page).click();
  await expect(map(page)).toBeVisible();
  const size = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.scrollHeight]);
  expect(size).toEqual([320, 640]);
  expect(loaded.filter(url => /\/world-\w+\.txt$/.test(url))).toHaveLength(1);
  const small = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>(".map-view button")]
    .map(element => ({ name: element.innerText, box: element.getBoundingClientRect() })).filter(({ box }) => box.width < 24 || box.height < 24).map(({ name, box }) => `${name} ${box.width}x${box.height}`));
  expect(small).toEqual([]);
  await section(page, "Explore").click();
  await find(page, "Basel");
  await panel(page, "Graph").click();
  await show(page).click();
  await expect(map(page)).toBeInViewport({ ratio: 0.5 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});
