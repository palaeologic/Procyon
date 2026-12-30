import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, surveyTest as test } from "./demo";

const answer = (page: Page) => page.getByRole("region", { name: "Answer" });
const section = (page: Page, name: string) => page.getByRole("navigation", { name: "Sections" }).getByRole("button", { name }).click();
async function ask(page: Page, text: string) {
  await page.getByLabel("In your own words").fill(text);
  await page.getByRole("main").getByRole("button", { name: "Ask", exact: true }).click();
}
/** The cells of each row, without the heading. */
const rows = async (page: Page) => (await answer(page).getByRole("row").allInnerTexts()).slice(1).map(row => row.split(/[\t\n]+/).map(cell => cell.trim()).filter(Boolean));

test("records are counted in plain words, and every number opens the records behind it", async ({ page, as }) => {
  await as("Reader");
  await section(page, "Ask");
  await ask(page, "How many samples per site?");
  await expect(answer(page).getByText("Number of Sample records, for each Site (Taken at).").first()).toBeVisible();
  await expect(answer(page).getByRole("row")).toHaveCount(15);
  expect((await rows(page)).slice(0, 4)).toEqual([["Basel", "12"], ["Porto", "12"], ["Lisbon", "11"], ["Zürich", "6"]]);
  expect(await rows(page)).toContainEqual(["None recorded", "1"]);
  // The page says why these add up to 61, although there are 60 samples.
  await expect(answer(page)).toContainText("1 record belongs to more than one group and counts in each, so the groups add up to more than the whole.");

  await answer(page).getByRole("button", { name: "12 records, Basel" }).click();
  const dialog = page.getByRole("dialog", { name: "12 records" });
  await expect(dialog.getByRole("row")).toHaveCount(13);
  await dialog.getByRole("button", { name: "Sample 007" }).click();
  await expect(page.getByRole("complementary", { name: "Details" }).getByRole("heading", { name: "Sample 007" })).toBeVisible();
  // The question is still there for whoever comes back.
  await section(page, "Ask");
  await expect(answer(page).getByRole("button", { name: "12 records, Basel" })).toBeInViewport();
});

test("an average leaves out what isn't a number, and says so", async ({ page, as }) => {
  await as("Reader");
  await section(page, "Ask");
  await ask(page, "Average dilution per isotype");
  await expect(answer(page).getByText("Average Dilution of Staining records, for each Isotype of the Antibody (With antibody).").first()).toBeVisible();
  await expect(answer(page).getByRole("row")).toHaveCount(5);
  expect(await rows(page)).toEqual([["IgG2b", "350", "10", "1", "1"], ["IgG2a", "216.67", "10", "1", "0"], ["IgM", "175", "10", "1", "1"], ["IgG1", "87.5", "10", "1", "1"]]);
  await expect(answer(page)).toContainText("4 records have no value. That is not the same as zero. 3 values aren't numbers and are left out.");
  await answer(page).getByRole("button", { name: "10 records, IgG1" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Dilution: average 87.5, sum 700, smallest 50, largest 100.");
  await expect(dialog.getByRole("row", { name: /neat/ })).toHaveCount(1);
  await expect(dialog.getByRole("row", { name: /No value/ })).toHaveCount(1);
});

test("menus lead to something several links away, and groups can be left out, sorted and exported", async ({ page, as }) => {
  await as("Reader");
  await section(page, "Ask");
  await page.getByLabel("Find", { exact: true }).selectOption({ label: "Sample (60)" });
  await page.getByRole("button", { name: "Find records" }).click();
  await answer(page).getByRole("button", { name: "Count and compare" }).click();
  await page.getByLabel("Show the").selectOption("sum");
  await page.getByLabel("Attribute to compare").selectOption("Volume");
  await page.getByLabel("What of the Site, group 1").selectOption({ label: "Country (Lies in)" });
  await page.getByLabel("What of the Country, group 1").selectOption({ label: "Continent" });
  await expect(answer(page).getByText("Sum of Volume of Sample records, for each Continent of the Country (Taken at, then Lies in).").first()).toBeVisible();
  await expect.poll(async () => (await rows(page))[0]?.[0]).toBe("Europe");
  await page.getByRole("button", { name: "And for each…" }).click();
  await page.getByLabel("Part of the date, group 2").selectOption("by year");
  await expect.poll(async () => (await rows(page)).map(row => row.slice(0, 2))).toContainEqual(["Africa", "2026"]);
  await page.getByRole("button", { name: "Don't group by Year of Taken on" }).click();
  await page.getByRole("button", { name: "Leave out some groups" }).click();
  await page.getByLabel("Limit for a group").fill("2");
  await expect(answer(page)).toContainText("Only groups with at least 2 records.");
  await expect(answer(page)).toContainText(/\d of \d groups meet your condition\. The others are left out\./);
  await answer(page).getByRole("button", { name: "Continent of the Country", exact: true }).click();
  const heading = answer(page).getByRole("columnheader", { name: "Continent of the Country" });
  await expect(heading).toHaveAttribute("aria-sort", "ascending");
  await expect.poll(async () => (await rows(page)).map(([name]) => name)).toEqual(["Africa", "Asia", "Europe", "Oceania", "None recorded"]);

  const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Export as CSV" }).click()]);
  const lines = readFileSync(await file.path(), "utf8").trimEnd().split("\r\n");
  expect(lines[0]).toBe("Continent of the Country,Records,Values,Records without a value,Values that can't be read,Sum of Volume,Average Volume,Smallest Volume,Largest Volume");
  expect(lines[3]).toMatch(/^Europe,\d+,\d+,\d+,0,\d+\.\d,0\.\d+,0\.1,0\.7$/);
  expect(lines[6]).toMatch(/^"All records, each counted once",60,53,7,0,21,0\.396226415094,0\.1,0\.7$/);
  expect(lines[7]).toContain("Sum of Volume of Sample records");
  expect(lines[8]).toContain("Survey, version 1");
});

test("each reader gets numbers of their own, and nothing hints at the rest", async ({ page, as }) => {
  await as("Reviewer");
  await section(page, "Ask");
  await ask(page, "How many samples per site?");
  await expect(answer(page).getByRole("heading", { name: "65 records" })).toBeVisible();
  await expect(answer(page).getByRole("button", { name: "6 records, Tromsø" })).toBeVisible();
  await page.getByRole("button", { name: "Sign out" }).click();
  await as("Reader");
  await section(page, "Ask");
  await ask(page, "How many samples per site?");
  await expect(answer(page).getByRole("heading", { name: "60 records" })).toBeVisible();
  await expect(answer(page).getByRole("row", { name: /Basel/ })).toBeVisible();
  await expect(page.locator("body")).not.toContainText("Tromsø");
  await expect(answer(page)).toContainText("1 record belongs to more than one group");
});

test("counting works with the keyboard alone, and what isn't understood is said", async ({ page, as }) => {
  await as("Reader");
  await section(page, "Ask");
  await page.getByLabel("In your own words").fill("average isotype per site");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alert")).toHaveText("“Isotype” holds text, so there is no average of it.");
  await page.getByLabel("In your own words").fill("samples per month");
  await page.keyboard.press("Enter");
  const may = answer(page).getByRole("button", { name: "7 records, May 2026" });
  await expect(may).toBeVisible();
  for (let i = 0; i < 80 && !await may.evaluate(element => element === document.activeElement); i++) await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "7 records" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(may).toBeFocused();
});

test("the numbers fit a 320 pixel wide screen", async ({ page, as }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await as("Reader");
  await section(page, "Ask");
  const wide = () => page.evaluate(() => document.documentElement.scrollWidth);
  for (const text of ["How many samples per site and month?", "Average storage temperature of samples per status", "Latest taken on per country"]) {
    await ask(page, text);
    await expect(answer(page).getByRole("row").nth(1)).toBeVisible();
    expect(await wide()).toBeLessThanOrEqual(320);
    // Nobody should have to swipe for the number.
    const { x, width } = (await answer(page).locator(".measure span").first().boundingBox())!;
    expect(x + width).toBeLessThanOrEqual(320);
  }
  const small = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>(".answer button, .answer select, .answer input, .answer summary")]
    .map(element => ({ name: element.innerText, box: element.getBoundingClientRect() })).filter(({ box }) => box.width > 0 && (box.width < 24 || box.height < 24)).map(({ name, box }) => `${name} ${box.width}x${box.height}`));
  expect(small).toEqual([]);
});
