import { expect, surveyTest, test } from "./demo";
import { answer, ask, details, find, graph, panel, readout, reopen, results, search, section } from "./parts";
import { check } from "./rules";

// The checker is a script of its own, which the app's own policy would rightly refuse. Automated rules
// find perhaps half of all problems, so the tests below also use the app by keyboard and at high zoom.
test.use({ bypassCSP: true });

for (const colorScheme of ["light", "dark"] as const) {
  test(`every screen passes the automated rules in ${colorScheme}`, async ({ page, as }) => {
    test.setTimeout(120_000);
    await page.emulateMedia({ colorScheme });
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Procyon demo" })).toBeVisible();
    await check(page, "sign-in");
    await as("Reviewer");
    await expect(page.getByRole("button", { name: /Try Target 014/ })).toBeVisible();
    await check(page, "start");
    await search(page).fill("target");
    await expect(results(page).getByRole("button", { name: /^Target 014/ })).toBeVisible();
    await check(page, "results");
    await page.getByLabel("Class to look in").selectOption({ label: "Allele (8)" });
    await expect(results(page).getByRole("button", { name: "Search all classes" })).toBeVisible();
    await check(page, "nothing found");
    await page.getByRole("button", { name: "Clear search" }).click();
    await page.getByRole("button", { name: /Try Target 014/ }).click();
    await expect(details(page).getByText("Attributes")).toBeVisible();
    await check(page, "record");
    await details(page).getByRole("button", { name: /^Recorded association/ }).click();
    await expect(graph(page, "26 records and 25 links")).toBeVisible();
    await page.getByRole("button", { name: "Moving around" }).click();
    await page.getByRole("button", { name: "Hide Receptor" }).click();
    await check(page, "graph with a hidden class");
    await page.getByRole("button", { name: /^Hide the search/ }).click();
    await check(page, "graph beside the details");
    await page.getByRole("button", { name: "Table", exact: true }).click();
    await page.getByRole("button", { name: "Why?" }).first().click();
    await expect(details(page).getByText("By this rule")).toBeVisible();
    await check(page, "table and explanation");
    await page.getByRole("button", { name: "Find a path" }).click();
    await expect(page.getByRole("dialog").getByRole("button", { name: /Allele 001/ })).toBeVisible();
    await check(page, "path");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: /Up to date/ }).click();
    await check(page, "about this data");
    await page.keyboard.press("Escape");
    await section(page, "Ask").click();
    await expect(page.getByRole("group", { name: "Examples" }).getByRole("button").first()).toBeVisible();
    await check(page, "ask");
    await ask(page, "Which recep have a target?");
    await expect(page.getByRole("alert")).toContainText("“recep” isn't a name here.");
    await check(page, "a word that isn't a name");
    await ask(page, "Which targets have at least 14 receptors?");
    await page.getByRole("button", { name: /at least 14 Recorded receptor links/ }).click();
    await expect(answer(page).getByRole("table")).toBeVisible();
    await check(page, "answer");
    await page.getByRole("button", { name: "Show the request" }).click();
    await check(page, "request");
    await page.keyboard.press("Escape");
    await ask(page, "Which recep have a target?");
    await expect(page.getByRole("alert")).toBeVisible();
    await check(page, "asked back after an answer");
    await page.getByRole("button", { name: "Back to the answer" }).click();
    await reopen(page);
    await page.getByRole("button", { name: "Add an attribute", exact: true }).click();
    await page.getByRole("button", { name: "And a link of theirs" }).click();
    await check(page, "a question put together");
    await section(page, "Definitions").click();
    await page.getByRole("region", { name: "Classes" }).getByRole("button", { name: /^Target/ }).click();
    await expect(details(page)).toContainText("Suggest a change");
    await check(page, "definitions");
    await section(page, "Saved views").click();
    await check(page, "saved views");
  });
}

surveyTest.use({ bypassCSP: true });
for (const colorScheme of ["light", "dark"] as const) {
  surveyTest(`long paths, numbers and the map pass them too in ${colorScheme}`, async ({ page, as }) => {
    surveyTest.setTimeout(120_000);
    page.setDefaultTimeout(10_000);
    await page.emulateMedia({ colorScheme });
    await as("Reader");
    await find(page, "Antibody 05");
    await page.getByRole("button", { name: "Find a path" }).click();
    await page.getByLabel("Second record").fill("Basel");
    await page.getByRole("dialog").getByRole("button", { name: /^Basel/ }).click();
    await page.getByRole("button", { name: "Find the path" }).click();
    await details(page).getByRole("button", { name: "Next path" }).click();
    await check(page, "paths of the same length");
    await find(page, "Sample 001");
    await page.getByRole("button", { name: "Find a path" }).click();
    await page.getByLabel("Second record").fill("Passage 20");
    await page.getByRole("dialog").getByRole("button", { name: /^Passage 20/ }).click();
    await check(page, "path dialog");
    await page.getByRole("button", { name: "Find the path" }).click();
    await page.getByRole("button", { name: "Look up to 20 links away" }).waitFor();
    await check(page, "no path nearby");
    await page.getByRole("button", { name: "Look up to 20 links away" }).click();
    await expect(details(page).getByRole("listitem")).toHaveCount(21);
    await check(page, "long path");
    await page.getByRole("button", { name: "Table", exact: true }).click();
    await check(page, "long path as a table");

    await page.getByRole("button", { name: "Graph", exact: true }).click();
    await find(page, "Basel");
    await details(page).getByRole("button", { name: /^Taken at/ }).first().click();
    await page.getByRole("button", { name: "Map", exact: true }).click();
    await page.getByRole("application").getByRole("button", { name: "13 records, Basel" }).click();
    await expect(page.getByRole("region", { name: "Places on the map" }).getByRole("listitem")).toHaveCount(13);
    await check(page, "map of the graph");

    await section(page, "Ask").click();
    await ask(page, "Average dilution per isotype");
    await expect(answer(page).getByRole("row")).toHaveCount(5);
    await page.getByRole("button", { name: "Leave out some groups" }).click();
    await check(page, "average");
    await answer(page).getByRole("button", { name: "10 records, IgG1" }).click();
    await expect(page.getByRole("dialog").getByRole("row")).toHaveCount(11);
    await check(page, "records behind a number");
    await page.keyboard.press("Escape");
    await ask(page, "Average storage temperature per site and month");
    await expect(answer(page).getByRole("row").nth(3)).toBeVisible();
    await check(page, "negative numbers in two groups");
    await ask(page, "Where are the samples?");
    const map = page.getByRole("application");
    await map.waitFor();
    await page.getByRole("button", { name: "Moving around" }).click();
    for (let i = 0; i < 10; i++) await page.getByRole("button", { name: "Zoom in" }).click();
    await expect(page.getByText("This is as close as the map goes.")).toBeVisible();
    await check(page, "map with help");
  });
}

test("the whole journey works without a mouse", async ({ page, as }) => {
  await as("Reader");
  const reach = async (name: RegExp, key = "Tab") => {
    for (let i = 0; i < 80; i++) {
      await page.keyboard.press(key);
      const label = await page.evaluate(() => {
        const element = document.activeElement as HTMLElement;
        return element === document.body ? "" : element.getAttribute("aria-label") ?? element.innerText;
      });
      if (name.test(label)) return;
    }
    throw new Error(`Never reached ${name}`);
  };
  // The first page starts in the search. One key leads back to it from anywhere, and a link over the header.
  await expect(search(page)).toBeFocused();
  await reach(/^Skip to the main part$/, "Shift+Tab");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/#main$/);
  await page.keyboard.press("/");
  await page.keyboard.type("target 014");
  await expect(results(page).getByRole("status").first()).toHaveText("1 record");
  await reach(/^Target 014/);
  await page.keyboard.press("Enter");
  await expect(details(page).getByRole("button", { name: /^Recorded association/ })).toBeVisible();
  await reach(/^Recorded association/);
  await page.keyboard.press("Enter");
  await expect(graph(page, "26 records and 25 links")).toBeVisible();

  // On the graph: move to a record, along its link, and open the link.
  await reach(/^Graph of 26 records and 25 links$/);
  await page.keyboard.press("ArrowUp");
  await expect(readout(page)).toContainText("Receptor 001");
  await expect(page.locator("[aria-live=polite]")).toContainText("Receptor 001 · Receptor · 1 link here");
  await page.keyboard.press("Shift+ArrowRight");
  await expect(readout(page)).toContainText("Calculated · Target 014 → Recorded association → Receptor 001");
  await page.keyboard.press("Enter");
  await expect(details(page).getByRole("heading", { name: "Link" })).toBeVisible();
  await reach(/^Why\?$/);
  await page.keyboard.press("Enter");
  await expect(details(page).getByRole("heading", { name: "Why is this here?" })).toBeVisible();
});

test("a record can be moved without dragging it, by key and by button", async ({ page, as }) => {
  await as("Reader");
  await page.getByRole("button", { name: /Try Target 014/ }).click();
  await details(page).getByRole("button", { name: /^Includes allele/ }).click();
  await expect(graph(page, "2 records and 1 link")).toBeVisible();
  /** Where a saved view would put each record. */
  const places = async () => {
    await page.getByRole("button", { name: "Save view" }).click();
    const [request] = await Promise.all([page.waitForRequest(/views\/save/), page.getByRole("button", { name: "Save for me" }).click()]);
    await expect(page.getByText("Saved. You can find it")).toBeVisible();
    await page.keyboard.press("Escape");
    return request.postDataJSON().view.positions as Record<string, [number, number]> | undefined;
  };
  expect(await places()).toBeUndefined();
  await page.getByRole("application").focus();
  await page.keyboard.press("m");
  await expect(page.locator("[aria-live=polite]")).toHaveText(/^Arrow keys now move this record/);
  for (const key of ["ArrowRight", "ArrowRight", "ArrowDown", "m", "ArrowUp"]) await page.keyboard.press(key);
  expect(await places()).toEqual({ target014: [48, 24] });
  // One undo takes the whole move back.
  await page.getByRole("button", { name: "Undo" }).click();
  expect(await places()).toBeUndefined();

  await page.getByRole("button", { name: "Moving around" }).click();
  const steps = page.getByRole("group", { name: "Move the selected record" });
  await steps.getByRole("button", { name: "Left" }).click();
  await steps.getByRole("button", { name: "Up" }).click();
  expect(await places()).toEqual({ target014: [-24, -24] });
});

// Systems differ in their fonts, and letters on one can be a fifth wider than on another.
for (const font of ["the system's font", "a wide font"]) test(`nothing is cut off or needs sideways scrolling on a 320 pixel wide screen, with ${font}`, async ({ page, as }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await as("Reader");
  if (font === "a wide font") await page.addStyleTag({ content: "* { font-family: Verdana, 'DejaVu Sans', sans-serif !important; }" });
  const wide = () => page.evaluate(() => document.documentElement.scrollWidth);
  expect(await wide()).toBeLessThanOrEqual(320);
  await page.getByRole("button", { name: /Try Target 014/ }).click();
  await panel(page, "Details").click();
  await details(page).getByRole("button", { name: /^Recorded receptor link/ }).click();
  expect(await wide()).toBeLessThanOrEqual(320);
  for (const name of ["Search", "Details", "Graph"]) {
    await panel(page, name).click();
    expect(await wide()).toBeLessThanOrEqual(320);
  }
  for (const name of ["Ask", "Definitions", "Saved views"]) {
    await section(page, name).click();
    expect(await wide()).toBeLessThanOrEqual(320);
    if (name !== "Definitions") continue;
    await panel(page, "List").click();
    await page.getByRole("region", { name: "Classes" }).getByRole("button", { name: /^Target/ }).click();
    expect(await wide()).toBeLessThanOrEqual(320);
  }
});

test("every control is at least 24 by 24 pixels, or a link within text", async ({ page, as }) => {
  await as("Reviewer");
  await page.getByRole("button", { name: /Try Target 014/ }).click();
  await details(page).getByRole("button", { name: /^Recorded receptor link/ }).click();
  await expect(details(page).getByText("Attributes")).toBeVisible();
  // What is drawn on a canvas can have any size. Beside it there is always a list of the same things.
  const small = () => page.evaluate(() => [...document.querySelectorAll<HTMLElement>("button, select, input, summary, a[href]")]
    .filter(element => element.offsetParent && !element.matches(".link, .skip, .bottom a, [role=application] *"))
    .map(element => ({ name: element.innerText || element.getAttribute("aria-label"), box: element.getBoundingClientRect() }))
    .filter(({ box }) => box.width > 0 && (box.width < 24 || box.height < 24)).map(({ name, box }) => `${name} ${box.width}x${box.height}`));
  expect(await small()).toEqual([]);
  await section(page, "Definitions").click();
  await page.getByRole("button", { name: /^Links and attributes/ }).click();
  await page.getByRole("region", { name: "Classes" }).getByRole("button", { name: /^Target/ }).click();
  await expect(details(page).getByText("Links from it")).toBeVisible();
  expect(await small()).toEqual([]);
});
