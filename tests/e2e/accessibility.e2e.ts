import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, test } from "./demo";

/**
 * IBM's accessibility checker, with its WCAG 2.2 A and AA rules. Automated rules find perhaps
 * half of all problems, so the tests below also use the app by keyboard and at high zoom.
 */
const engine = readFileSync("node_modules/accessibility-checker-engine/ace.js", "utf8");
interface Finding { ruleId: string; value: [string, string]; message: string; path: { dom: string }; snippet: string }

async function check(page: Page, where: string) {
  await page.evaluate(engine);
  const findings = await page.evaluate(async () => {
    const { ace } = window as unknown as { ace: { Checker: new () => { check(node: Document, guidelines: string[]): Promise<{ results: Finding[] }> } } };
    return (await new ace.Checker().check(document, ["WCAG_2_2"])).results;
  });
  const failures = findings.filter(({ value }) => value[0] === "VIOLATION" && value[1] === "FAIL")
    .map(({ ruleId, message, snippet }) => `${where}: ${ruleId}: ${message} ${snippet.slice(0, 160)}`);
  expect(failures).toEqual([]);
}
const section = (page: Page, name: string) => page.getByRole("navigation", { name: "Sections" }).getByRole("button", { name }).click();

// The checker is a script of its own, which the app's own policy would rightly refuse.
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
    await page.getByRole("button", { name: /Try Target 014/ }).click();
    const main = page.getByRole("main"), details = page.getByRole("complementary", { name: "Details" });
    await expect(details.getByText("Attributes")).toBeVisible();
    await check(page, "record");
    await main.getByRole("button", { name: /Recorded association/ }).click();
    await expect(page.locator(".detail-line")).toContainText("25 links");
    await page.getByRole("button", { name: "Moving around" }).click();
    await check(page, "graph");
    await page.getByRole("button", { name: "Table", exact: true }).click();
    await page.getByRole("button", { name: "Why?" }).first().click();
    await expect(details.getByText("By this rule")).toBeVisible();
    await check(page, "table and explanation");
    await page.getByRole("button", { name: "Find a path" }).click();
    await expect(page.getByRole("dialog").getByRole("button", { name: /Allele 001/ })).toBeVisible();
    await check(page, "path");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: /Up to date/ }).click();
    await check(page, "about this data");
    await page.keyboard.press("Escape");
    await section(page, "Ask");
    await page.getByLabel("In your own words").fill("Which targets have at least 14 receptors?");
    await main.getByRole("button", { name: "Ask", exact: true }).click();
    await page.getByRole("button", { name: /at least 14 Recorded receptor links/ }).click();
    await expect(page.getByRole("region", { name: "Answer" }).getByRole("table")).toBeVisible();
    await page.getByRole("button", { name: "Add an attribute", exact: true }).click();
    await check(page, "ask");
    await section(page, "Definitions");
    await page.getByRole("region", { name: "Classes" }).getByRole("button", { name: "Target", exact: true }).click();
    await expect(details).toContainText("records you can see");
    await check(page, "definitions");
    await section(page, "Saved views");
    await check(page, "saved views");
  });
}

test("the whole journey works without a mouse", async ({ page, as }) => {
  await as("Reader");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Skip to the main part" })).toBeFocused();
  await page.keyboard.press("/");
  await page.keyboard.type("target 014");
  await expect(page.getByText("1 result")).toBeVisible();
  const reach = async (name: RegExp) => {
    for (let i = 0; i < 80; i++) {
      await page.keyboard.press("Tab");
      const label = await page.evaluate(() => {
        const element = document.activeElement as HTMLElement;
        return element === document.body ? "" : element.getAttribute("aria-label") ?? element.innerText;
      });
      if (name.test(label)) return;
    }
    throw new Error(`Never reached ${name}`);
  };
  await reach(/^Target 014/);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("main").getByRole("button", { name: /Recorded association/ })).toBeVisible();
  await reach(/Recorded association/);
  await page.keyboard.press("Enter");
  await expect(page.locator(".detail-line")).toContainText("26 records, 25 links");

  // On the graph: move to a record, along its link, and open the link.
  await reach(/^Graph of 26 records and 25 links$/);
  await page.keyboard.press("ArrowUp");
  await expect(page.locator(".detail-line")).toContainText("Receptor 001");
  await expect(page.locator("[aria-live=polite]")).toContainText("Receptor 001 · Receptor · 1 link here");
  await page.keyboard.press("Shift+ArrowRight");
  await expect(page.locator(".detail-line")).toContainText("Calculated · Target 014 → Recorded association → Receptor 001");
  await page.keyboard.press("Enter");
  const details = page.getByRole("complementary", { name: "Details" });
  await expect(details.getByRole("heading", { name: "Link" })).toBeVisible();
  await reach(/^Why\?$/);
  await page.keyboard.press("Enter");
  await expect(details.getByRole("heading", { name: "Why is this here?" })).toBeVisible();
});

test("a record can be moved without dragging it, by key and by button", async ({ page, as }) => {
  await as("Reader");
  await page.getByRole("button", { name: /Try Target 014/ }).click();
  await page.getByRole("main").getByRole("button", { name: /Includes allele/ }).click();
  await expect(page.locator(".detail-line")).toContainText("2 records, 1 link");
  /** Where a saved view would put each record. */
  const places = async () => {
    await page.getByRole("button", { name: "Save view" }).click();
    const [request] = await Promise.all([page.waitForRequest(/views\/save/), page.getByRole("button", { name: "Save for me" }).click()]);
    await expect(page.getByText("Saved. You can find it")).toBeVisible();
    await page.keyboard.press("Escape");
    return request.postDataJSON().view.positions as Record<string, [number, number]> | undefined;
  };
  expect(await places()).toBeUndefined();
  const graph = page.getByRole("application");
  await graph.focus();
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
  await page.getByRole("main").getByRole("button", { name: /Recorded receptor link/ }).click();
  expect(await wide()).toBeLessThanOrEqual(320);
  for (const name of ["Search", "Details", "Graph"]) {
    await page.getByRole("navigation", { name: "Panels" }).getByRole("button", { name }).click();
    expect(await wide()).toBeLessThanOrEqual(320);
  }
  for (const name of ["Ask", "Definitions", "Saved views"]) {
    await section(page, name);
    expect(await wide()).toBeLessThanOrEqual(320);
  }
});

test("every control is at least 24 by 24 pixels, or a link within text", async ({ page, as }) => {
  await as("Reviewer");
  await page.getByRole("button", { name: /Try Target 014/ }).click();
  await page.getByRole("main").getByRole("button", { name: /Recorded receptor link/ }).click();
  await expect(page.getByRole("complementary", { name: "Details" }).getByText("Attributes")).toBeVisible();
  const small = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("button, select, input, summary, a[href]")]
    .filter(element => element.offsetParent && !element.matches(".link, .skip, .bottom a"))
    .map(element => ({ name: element.innerText || element.getAttribute("aria-label"), box: element.getBoundingClientRect() }))
    .filter(({ box }) => box.width > 0 && (box.width < 24 || box.height < 24)).map(({ name, box }) => `${name} ${box.width}x${box.height}`));
  expect(small).toEqual([]);
});
