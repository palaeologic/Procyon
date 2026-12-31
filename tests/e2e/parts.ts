/** The parts of the page that most tests use, by the names that a screen reader says. */
import type { Page } from "@playwright/test";

export const section = (page: Page, name: string) => page.getByRole("navigation", { name: "Sections" }).getByRole("button", { name });
/** On a narrow screen only one part of Explore fits. */
export const panel = (page: Page, name: string) => page.getByRole("navigation", { name: "Panels" }).getByRole("button", { name });
export const details = (page: Page) => page.getByRole("complementary", { name: "Details" });
export const search = (page: Page) => page.getByLabel("Search records");
/** What a search found, on the first page as well as beside the graph. */
export const results = (page: Page) => page.locator(".results");
/** Finds a record and opens it. */
export async function find(page: Page, text: string, name = new RegExp("^" + text, "i")) {
  await search(page).fill(text);
  await results(page).getByRole("button", { name }).click();
}
/** The search on the page of definitions, and a class on its canvas. */
export const terms = (page: Page) => page.getByLabel("Find classes, links and rules");
export const card = (page: Page, name: string | RegExp) => page.getByRole("application").locator(".class-card").filter({ hasText: typeof name === "string" ? new RegExp(`^${name.replaceAll(" ", "\\s")}$`) : name });
/** The canvas, by what is on it, such as "26 records and 25 links". */
export const graph = (page: Page, holds: string) => page.getByRole("application", { name: "Graph of " + holds, exact: true });
/** What the canvas says about the item under the pointer, or the one with the focus. */
export const readout = (page: Page) => page.locator(".readout");

/** How a question in Ask was understood, in one sentence above its answer. */
export const question = (page: Page) => page.getByRole("heading", { level: 1 });
/** What comes back in Ask and in Query. */
export const answer = (page: Page) => page.getByRole("region", { name: "Answer" });
/** Opens the menus of a question that already has an answer. */
export async function reopen(page: Page) {
  const edit = page.getByRole("button", { name: "Edit", exact: true });
  if (await edit.isVisible()) await edit.click();
}
/** Asks in plain words. */
export async function ask(page: Page, words: string) {
  await page.getByLabel("In your own words").fill(words);
  await page.keyboard.press("Enter");
}
