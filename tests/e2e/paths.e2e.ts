import type { Page } from "@playwright/test";
import { expect, surveyTest as test } from "./demo";
import { check } from "./rules";

test.use({ bypassCSP: true });

const details = (page: Page) => page.getByRole("complementary", { name: "Details" });
const panel = (page: Page, name: string) => page.getByRole("navigation", { name: "Panels" }).getByRole("button", { name }).click();
async function find(page: Page, from: string, to: string) {
  await page.getByLabel("Search records, classes and relationships").fill(from);
  await page.getByRole("complementary", { name: "Search" }).getByRole("button", { name: new RegExp("^" + from) }).click();
  await page.getByRole("button", { name: "Find a path" }).click();
  await page.getByLabel("Second record").fill(to);
  await page.getByRole("dialog").getByRole("button", { name: new RegExp("^" + to) }).click();
  await page.getByRole("button", { name: "Find the path" }).click();
}

test("a path that is longer than usual is offered, and told record by record everywhere", async ({ page, as }) => {
  await as("Reader");
  await find(page, "Passage 20", "Sample 001");
  await expect(page.getByText("No path of 6 links or fewer connects these two records in the data you can see.")).toBeVisible();
  await page.getByRole("button", { name: "Look up to 20 links away" }).click();
  await expect(page.getByText("Found a path of 20 links.")).toBeVisible();
  await expect(page.locator(".detail-line small")).toHaveText("21 records, 20 links");
  const steps = details(page).getByRole("listitem");
  await expect(steps).toHaveCount(21);
  await expect(steps.first()).toHaveText(/^Passage 20Grown from Original Survey, version 1$/);
  await expect(steps.nth(19)).toHaveText(/^Passage 01Started from Original/);
  await expect(steps.last()).toHaveText("Sample 001");
  await check(page, "long path");

  // Whoever looks at one record on the way finds the path again.
  await page.getByRole("button", { name: "Table", exact: true }).click();
  const table = page.getByRole("table", { name: "Path of 20 links, from Passage 20 to Sample 001" });
  await expect(table.getByRole("row")).toHaveCount(22);
  await table.getByRole("button", { name: "Passage 07" }).click();
  await expect(details(page).getByRole("heading", { name: "Passage 07" })).toBeVisible();
  await details(page).getByRole("button", { name: "Back to the path" }).click();
  await expect(steps).toHaveCount(21);
  await check(page, "long path as a table");
});

test("a link that was recorded the other way round is marked, and explained in words", async ({ page, as }) => {
  await as("Reader");
  await find(page, "Basel", "Passage 02");
  await expect(details(page)).toContainText("An arrow up marks a link that was recorded the other way round.");
  await expect(details(page).getByRole("listitem")).toHaveText([
    /^BaselTaken at \(the other way round\)/, /^Sample 001Started from \(the other way round\)/, /^Passage 01Grown from \(the other way round\)/, /^Passage 02$/,
  ]);
});

test("a short cut that only others may see leaves no trace", async ({ page, as }) => {
  await as("Reviewer");
  await find(page, "Passage 20", "Sample 001");
  await expect(details(page)).toContainText("3 links from Passage 20 to Sample 001");
  await page.getByRole("button", { name: "Sign out" }).click();
  await as("Reader");
  await find(page, "Passage 20", "Sample 001");
  await expect(page.getByText("No path of 6 links or fewer")).toBeVisible();
  await find(page, "Passage 21", "Sample 001");
  await page.getByRole("button", { name: "Look up to 20 links away" }).click();
  await expect(page.getByText("No path of 20 links or fewer connects these two records in the data you can see.")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Look/ })).toHaveCount(0);
});

test("a long path fits a 320 pixel wide screen", async ({ page, as }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await as("Reader");
  const wide = () => page.evaluate(() => document.documentElement.scrollWidth);
  await panel(page, "Search");
  await find(page, "Passage 20", "Sample 001");
  const further = page.getByRole("button", { name: "Look up to 20 links away" });
  await expect(further).toBeInViewport({ ratio: 1 });
  expect(await wide()).toBeLessThanOrEqual(320);
  await further.click();
  await expect(page.getByText("Found a path of 20 links.")).toBeVisible();
  await panel(page, "Details");
  await expect(details(page).getByRole("listitem")).toHaveCount(21);
  expect(await wide()).toBeLessThanOrEqual(320);
  await panel(page, "Graph");
  await page.getByRole("button", { name: "Table", exact: true }).click();
  // The names and the links fit. Kind and source are a swipe away.
  await expect(page.getByRole("table", { name: /^Path of 20 links/ }).getByRole("button", { name: "Grown from" }).first()).toBeInViewport({ ratio: 1 });
  expect(await wide()).toBeLessThanOrEqual(320);
});
