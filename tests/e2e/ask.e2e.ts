/** Ask: the question on a page of its own, then its answer below the field for the next one. */
import type { Locator, Page } from "@playwright/test";
import { expect, surveyTest as test } from "./demo";
import { answer, ask, details, question, reopen, section } from "./parts";

const field = (page: Page) => page.getByLabel("In your own words");
const examples = (page: Page) => page.getByRole("group", { name: "Examples" }).getByRole("button");
const menus = (page: Page) => page.getByRole("region", { name: "Question" });
const rows = (page: Page) => answer(page).getByRole("region", { name: "Records" }).getByRole("row");
const back = (page: Page) => page.getByRole("button", { name: "Back to the answer" });
const showAs = (page: Page, name: string) => answer(page).getByRole("group", { name: "Show as" }).getByRole("button", { name });

test("whoever opens the page can type at once, and every example has an answer", async ({ page, as }) => {
  await as("Reader");
  await section(page, "Ask").click();
  await expect(field(page)).toBeFocused();
  const texts = await examples(page).allInnerTexts();
  expect(texts.length).toBeGreaterThan(3);
  for (const text of texts) {
    await reopen(page);
    await examples(page).filter({ hasText: text }).click();
    await expect(answer(page).getByRole("heading", { name: /^[1-9]\d* records?$/ })).toBeVisible();
  }
  // The last one asks where something is.
  await expect(page.getByRole("application", { name: /^Map of/ })).toBeVisible();
});

test("one question follows the other in the same field, by keyboard alone", async ({ page, as }) => {
  await as("Reader");
  await section(page, "Ask").click();
  await expect(field(page)).toBeFocused();
  await page.keyboard.type("Which samples have a taken at link?");
  await page.keyboard.press("Enter");
  await expect(question(page)).toHaveText("Sample records with a Taken at link");
  await expect(rows(page).nth(1)).toBeVisible();
  // The words stay in view, and the next ones replace them. Until those are asked, so does the answer.
  await expect(field(page)).toBeFocused();
  await expect(field(page)).toHaveValue("Which samples have a taken at link?");
  await page.keyboard.type("How many samples per site?");
  await expect(field(page)).toHaveValue("How many samples per site?");
  await expect(question(page)).toHaveText("Sample records with a Taken at link");
  await page.keyboard.press("Enter");
  await expect(question(page)).toHaveText("Number of Sample records, for each Site (Taken at)");
  await expect(answer(page).getByRole("row", { name: /Basel/ })).toBeVisible();
  const place = (await answer(page).boundingBox())!;

  // An unclear one is asked back in the place of the old answer.
  await page.keyboard.type("How many stains per site?");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alert")).toContainText("“stains” isn't a name here.");
  await expect(answer(page)).toHaveCount(0);
  await expect(question(page)).not.toContainText("Sample");
  expect((await page.getByRole("alert").boundingBox())!.y - place.y).toBeLessThan(40);
  await expect(field(page)).toBeFocused();
  await expect(field(page)).toHaveValue("How many stains per site?");
  // The old answer is a step away, together with its words.
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(back(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(question(page)).toHaveText("Number of Sample records, for each Site (Taken at)");
  await expect(field(page)).toHaveValue("How many samples per site?");
  await expect(answer(page).getByRole("row", { name: /Basel/ })).toBeVisible();
  // The same button now leads to the menus.
  await expect(page.getByRole("button", { name: "Edit", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(menus(page).getByLabel("Find", { exact: true })).toBeFocused();
  await expect(field(page)).toHaveValue("How many samples per site?");
});

test("an answer that comes late doesn't take the place of the next one", async ({ page, as }) => {
  await as("Reader");
  await section(page, "Ask").click();
  let release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  let late = 0;
  await page.route("**/rpc", async route => {
    const { op, input } = route.request().postDataJSON() as { op: string; input: { where?: object[] } };
    if (op === "pattern" && input.where?.length) { late++; await held; }
    // The page may have given up on it by now.
    await route.continue().catch(() => {});
  });
  await ask(page, "Which samples have a taken at link?");
  await expect(answer(page).getByRole("heading", { name: "Looking…" })).toBeVisible();
  await expect.poll(() => late).toBe(1);
  await ask(page, "Which sites are there?");
  await expect(answer(page).getByRole("button", { name: "Basel" })).toBeVisible();
  release();
  await page.waitForTimeout(400);
  await expect(question(page)).toHaveText("Site records");
  await expect(answer(page).getByRole("button", { name: "Basel" })).toBeVisible();
  await expect(answer(page)).not.toContainText("Sample");
});

test("the question makes room for its answer, and comes back as it was", async ({ page, as }) => {
  await page.setViewportSize({ width: 1200, height: 818 });
  await as("Reader");
  await section(page, "Ask").click();
  await ask(page, "Which samples have at least 1 taken at link?");
  await expect(question(page)).toHaveText("Sample records with a Taken at link");
  // The field and what was understood share one low bar.
  const box = async (part: Locator) => (await part.boundingBox())!;
  const words = await box(field(page)), understood = await box(question(page));
  expect(understood.x).toBeGreaterThan(words.x + words.width);
  expect(Math.abs(understood.y + understood.height / 2 - words.y - words.height / 2)).toBeLessThan(2);
  expect((await box(answer(page))).y).toBeLessThanOrEqual(121);
  // The table has the rest of the window, and scrolls below its head.
  await expect(rows(page).nth(10)).toBeInViewport();
  const head = answer(page).getByRole("columnheader").first(), place = await head.boundingBox();
  await answer(page).getByRole("region", { name: "Records" }).evaluate(table => table.scrollTo(0, 900));
  await expect(rows(page).nth(1)).not.toBeInViewport();
  expect(await head.boundingBox()).toEqual(place);
  await expect(answer(page).getByText(/^Showing 50 of \d+$/)).toBeInViewport();

  await reopen(page);
  await expect(field(page)).toHaveValue("Which samples have at least 1 taken at link?");
  await expect(answer(page)).toHaveCount(0);
  await page.getByLabel("Number of records").fill("2");
  // What wasn't asked is forgotten.
  await back(page).click();
  await expect(question(page)).toHaveText("Sample records with a Taken at link");
  await reopen(page);
  await expect(page.getByLabel("Number of records")).toHaveValue("1");
  await page.getByLabel("Number of records").fill("2");
  await page.getByRole("button", { name: "Find records" }).click();
  await expect(question(page)).toHaveText("Sample records with at least 2 Taken at links");
  await expect(answer(page).getByRole("heading", { name: "1 record" })).toBeVisible();
  // The words that were typed before don't say this any more, so the field shows what one can write, and that it is only an example.
  await expect(field(page)).toHaveValue("");
  await expect(field(page)).toHaveAttribute("placeholder", /^For example: Which .+\?$/);
  await expect(field(page)).toBeFocused();
});

test("whoever comes back from a record finds the list where it was", async ({ page, as }) => {
  await as("Reader");
  await section(page, "Ask").click();
  for (const [words, far] of [["Which samples have a taken at link?", "Sample 048"], ["How many samples per site and month?", "Reykjavík"]] as const) {
    await ask(page, words);
    const row = answer(page).getByRole("row", { name: far }).first();
    await expect(row).not.toBeInViewport();
    await row.scrollIntoViewIfNeeded();
    await row.getByRole("button").first().click();
    if (words.startsWith("How")) await page.getByRole("dialog").getByRole("button", { name: /^Sample/ }).first().click();
    await expect(details(page)).toBeVisible();
    await section(page, "Ask").click();
    await expect(row).toBeInViewport();
  }
});

test("a word that isn't a name here is pointed out, and a choice goes on from there, by keyboard alone", async ({ page, as }) => {
  await as("Reader");
  await section(page, "Ask").click();
  await expect(field(page)).toBeFocused();
  await page.keyboard.type("Average storage per site");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alert")).toContainText("“storage” isn't a name here. Do you mean this one?");
  // Nothing was asked yet, although only one name fits.
  await expect(answer(page)).toHaveCount(0);
  await expect(field(page)).toBeFocused();
  const choice = page.getByRole("alert").getByRole("button");
  await expect(choice).toHaveText("Storage temperatureattribute of Sample");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(choice).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(question(page)).toHaveText("Average Storage temperature of Sample records, for each Site (Taken at)");
  await expect(field(page)).toHaveValue("Average Storage temperature per site");
  // One that nothing resembles gets no choices, and the message goes as soon as someone types on.
  await field(page).fill("How many unicorns per site?");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alert")).toContainText("“unicorns” isn't a name here.");
  await expect(page.getByRole("alert").getByRole("button")).toHaveCount(0);
  await page.keyboard.type("!");
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("a question from menus reads like a sentence, and is one", async ({ page, as }) => {
  await as("Reader");
  await section(page, "Ask").click();
  await menus(page).getByLabel("Find", { exact: true }).selectOption({ label: "Staining (40)" });
  const add = async (name: string) => { await menus(page).getByRole("button", { name, exact: true }).click(); };
  await add("Add a link");
  await page.getByLabel("Link", { exact: true }).selectOption({ label: "Of sample" });
  await expect(page.getByLabel("Class at the other end").locator("option").first()).toHaveText("any Sample");
  await add("And an attribute of theirs");
  await page.getByLabel("Attribute", { exact: true }).selectOption({ label: "Status" });
  await page.getByLabel("Comparison").selectOption("is");
  // It can't be asked before it is complete.
  await expect(page.getByRole("button", { name: "Find records" })).toBeDisabled();
  await page.getByLabel("Value", { exact: true }).fill("stored");
  await add("Add an attribute");
  await expect(menus(page).locator(".joint")).toHaveText(["Find", "with", "where", "and where"]);
  await expect(menus(page)).toContainText("Staining records with an Of sample link where Status is “stored”, and where Dilution has a value");
  await page.getByRole("button", { name: "Find records" }).click();
  await expect(question(page)).toHaveText("Staining records with an Of sample link where Status is “stored”, and where Dilution has a value");
  await expect(rows(page).nth(1)).toBeVisible();

  // One record instead of a class, found by its name.
  await reopen(page);
  await page.getByLabel("Class at the other end").selectOption("one record…");
  await page.getByLabel("Find a record").fill("sample 007");
  await page.getByRole("button", { name: /^Sample 007/ }).click();
  await expect(menus(page)).toContainText("with an Of sample link to Sample 007 where Status");
  // A link that was ruled out has no column, because it would only hold zeros.
  await page.getByLabel("How many").selectOption("no");
  await page.getByRole("button", { name: "Find records" }).click();
  await expect(question(page)).toContainText("with no Of sample link to Sample 007");
  await expect(answer(page).getByRole("columnheader")).toHaveText(["Record", "Source"]);
});

test("the menus can be used by keyboard, and the focus goes where the next step is", async ({ page, as }) => {
  await as("Reader");
  await section(page, "Ask").click();
  const press = async (name: string) => { await menus(page).getByRole("button", { name, exact: true }).focus(); await page.keyboard.press("Enter"); };
  await expect(field(page)).toBeFocused();
  await press("Add a link");
  await expect(page.getByLabel("How many")).toBeFocused();
  await press("And an attribute of theirs");
  await expect(page.getByLabel("Attribute", { exact: true })).toBeFocused();
  await page.getByRole("button", { name: "Remove this condition" }).first().focus();
  await page.keyboard.press("Enter");
  await expect(menus(page).getByRole("button", { name: "And a link of theirs" })).toBeFocused();
  await page.getByLabel("Class at the other end").selectOption("one record…");
  await expect(page.getByLabel("Find a record")).toBeFocused();
  await page.keyboard.type("basel");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: /^Basel/ }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Any record" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Class at the other end")).toBeFocused();
  await press("Remove this condition");
  await expect(menus(page).getByRole("button", { name: "Add a link" })).toBeFocused();
  // Enter asks as soon as the question is complete, and not a moment before.
  await press("Add an attribute");
  await page.getByLabel("Attribute", { exact: true }).selectOption({ label: "Status" });
  await page.getByLabel("Comparison").selectOption("is");
  await page.getByLabel("Value", { exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(answer(page)).toHaveCount(0);
  await page.keyboard.type("stored");
  await page.keyboard.press("Enter");
  await expect(question(page)).toHaveText("Sample records where Status is “stored”");
  await expect(rows(page).nth(1)).toBeVisible();
  await expect(field(page)).toBeFocused();

  await ask(page, "How many samples per site?");
  await expect(answer(page).getByRole("row", { name: /Basel/ })).toBeVisible();
  await page.getByRole("button", { name: "Leave out some groups" }).focus();
  await page.keyboard.press("Enter");
  await page.keyboard.type("12");
  await expect(answer(page).getByRole("row")).toHaveCount(3);
  await page.getByRole("button", { name: "Show every group" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Show the")).toBeFocused();
});

test("what asks back is in view, however far down someone was in the menus", async ({ page, as }) => {
  await page.setViewportSize({ width: 1200, height: 600 });
  await as("Reader");
  await section(page, "Ask").click();
  await ask(page, "Which samples have a taken at link?");
  await reopen(page);
  for (let i = 0; i < 7; i++) await menus(page).getByRole("button", { name: "Add an attribute", exact: true }).click();
  await examples(page).last().scrollIntoViewIfNeeded();
  await expect(menus(page).getByLabel("Find", { exact: true })).not.toBeInViewport();
  await ask(page, "How many stains per site?");
  await expect(page.getByRole("alert").getByRole("button")).toBeInViewport({ ratio: 1 });
});

test("what is sent can be read, and the words stay in the browser", async ({ page, as }) => {
  await as("Reader");
  await section(page, "Ask").click();
  const sent: string[] = [];
  page.on("request", request => { if (request.method() === "POST") sent.push(request.postData() ?? ""); });
  await ask(page, "How many samples by site, please?");
  await expect(page.getByRole("alert")).toBeVisible();
  await ask(page, "How many samples by site?");
  await answer(page).getByRole("button", { name: "Show the request" }).click();
  const request = JSON.parse(await page.getByRole("dialog").locator("pre").innerText()) as { op: string; input: object };
  expect(request.op).toBe("totals");
  await expect.poll(() => sent.map(body => JSON.parse(body) as { op: string; input: object }).find(({ op }) => op === "totals")?.input).toEqual({ ...request.input, limit: 50 });
  expect(sent.join()).not.toMatch(/how many|please/i);
  await page.keyboard.press("Escape");
  await showAs(page, "Records").click();
  await answer(page).getByRole("button", { name: "Show the request" }).click();
  await expect(page.getByRole("dialog").locator("pre")).toContainText('"op": "pattern"');
});

test.describe("a phone", () => {
  test.use({ viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true });

  test("the keyboard makes room for the answer, which is seen from the top", async ({ page, as }) => {
    await as("Reader");
    await section(page, "Ask").tap();
    await expect(field(page)).not.toBeFocused();
    await field(page).tap();
    await ask(page, "How many samples per site?");
    await expect(answer(page).getByRole("row", { name: /Basel/ })).toBeInViewport();
    await expect(field(page)).not.toBeFocused();
    await expect(field(page)).toHaveValue("How many samples per site?");
    const words = (await page.locator(".search-bar").boundingBox())!, understood = (await question(page).boundingBox())!;
    expect(words.width).toBeGreaterThan(350);
    expect(understood.y).toBeGreaterThanOrEqual(words.y + words.height);

    await field(page).tap();
    await ask(page, "How many stains per site?");
    await expect(page.getByRole("alert").getByRole("button")).toBeInViewport({ ratio: 1 });
    await expect(field(page)).not.toBeFocused();
    await back(page).tap();
    await reopen(page);
    for (let i = 0; i < 3; i++) await menus(page).getByRole("button", { name: "Add an attribute", exact: true }).tap();
    await page.getByRole("button", { name: "Find records" }).tap();
    await expect(question(page)).toContainText("Sample records where");
    await expect(question(page)).toBeInViewport();
    expect(await page.locator("#main").evaluate(main => main.scrollTop)).toBe(0);
  });
});

test.describe("small screens", () => {
  // The wide font comes in a style of its own, which the app's own policy would rightly refuse.
  test.use({ bypassCSP: true });

  for (const font of ["the system's font", "a wide font"]) test(`fits a 320 pixel wide screen, with ${font}, and every control is large enough`, async ({ page, as }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await as("Reader");
    if (font === "a wide font") await page.addStyleTag({ content: "* { font-family: Verdana, 'DejaVu Sans', sans-serif !important; }" });
    await section(page, "Ask").click();
    const fits = async (where: string) => {
      expect([where, await page.evaluate(() => [document.documentElement.scrollWidth, document.querySelector("#main")!.scrollWidth])]).toEqual([where, [320, 320]]);
      expect(await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("#main :is(button, input, select), dialog button")].filter(element => element.offsetParent && !element.matches(".link"))
        .map(element => ({ name: element.innerText || element.getAttribute("aria-label"), box: element.getBoundingClientRect() }))
        .filter(({ box }) => box.width < 24 || box.height < 24).map(({ name, box }) => `${name} ${box.width}x${box.height}`))).toEqual([]);
    };
    await fits("opened");
    await ask(page, "Average stor per site");
    await expect(page.getByRole("alert")).toBeVisible();
    await fits("a word that isn't a name");
    for (const name of ["Add a link", "And a link of theirs", "Add an attribute"]) await menus(page).getByRole("button", { name, exact: true }).first().click();
    await expect(page.getByLabel("Attribute", { exact: true })).toBeFocused();
    await fits("put together");
    // The answer is in view, not only its head.
    await ask(page, "How many samples per site?");
    await expect(answer(page).getByRole("row", { name: /Basel/ })).toBeInViewport();
    await fits("counted");
    await page.getByRole("button", { name: "Change what is counted" }).click();
    await page.getByRole("button", { name: "Leave out some groups" }).click();
    await fits("changing what is counted");
    await showAs(page, "Records").click();
    await expect(rows(page).nth(1)).toBeInViewport();
    await fits("records");
    await ask(page, "Average stor per site");
    await expect(page.getByRole("alert")).toBeInViewport();
    await fits("asked back after an answer");
    await back(page).click();
    await rows(page).nth(1).getByRole("button").click();
    await expect(page.getByRole("application", { name: /^Graph of/ })).toBeVisible();
  });
});
