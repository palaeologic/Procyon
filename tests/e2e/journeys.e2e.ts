import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./demo";
import { answer, details, find, graph, question, results, search, section } from "./parts";

async function openTarget(page: Page) {
  await page.getByRole("button", { name: /Try Target 014/ }).click();
  await details(page).getByRole("button", { name: /^Recorded receptor link/ }).click();
  await expect(graph(page, "26 records and 25 links")).toBeVisible();
}
const table = async (page: Page) => {
  await page.getByRole("button", { name: "Table", exact: true }).click();
  return page.getByRole("region", { name: "Records and links on the graph" });
};

/** Counts what a person does: each click, and each thing typed. */
class Hands {
  count = 0;
  async click(target: Locator) { this.count++; await target.click(); }
  async type(target: Locator, text: string) { this.count++; await target.fill(text); }
}

test("someone new can find out why a calculated link exists, in at most eight steps", async ({ page, as }) => {
  await as("Reader");
  const hands = new Hands();
  await hands.type(search(page), "target 014");
  await hands.click(results(page).getByRole("button", { name: /^Target 014/ }));
  await hands.click(details(page).getByRole("button", { name: /^Recorded association ?Calculated/ }));
  await expect(page.getByRole("main").getByRole("status")).toHaveText("Added 25 records. 1 more to show.");
  await hands.click(page.getByRole("button", { name: "Table", exact: true }));
  await hands.click(page.getByRole("row", { name: /Target 014 Recorded association Receptor 008/ }).getByRole("button", { name: "Why?" }));

  const why = details(page);
  await expect(why.getByRole("heading", { name: "Why is this here?" })).toBeVisible();
  await expect(why.getByRole("listitem").first()).toContainText("Target 014");
  await expect(why.getByRole("listitem").first()).toContainText("Recorded receptor link");
  await expect(why.getByRole("listitem").first()).toContainText("Original Record set A, version 2");
  await expect(why.getByRole("listitem").nth(1)).toContainText("Definitions, version 1");
  await expect(why.getByText("Calculated from")).toBeVisible();
  expect(hands.count).toBeLessThanOrEqual(8);

  // From the explanation to the original link on the graph, and to the meaning of the word.
  await why.getByRole("button", { name: "Show on the graph" }).click();
  await expect(details(page)).toContainText(/Target 014\s+Recorded receptor link\s+Receptor 008.*Record set A, version 2/);
  await expect(graph(page, "26 records and 26 links")).toBeVisible();
  await why.getByRole("button", { name: "Back" }).click();
  await why.getByRole("button", { name: "Read the definition" }).click();
  await expect(why).toContainText("no evidence of safety, potency, specificity or clinical suitability");
});

test("a class and its relationships can be found and read in at most eight steps", async ({ page, as }) => {
  await as("Reader");
  const hands = new Hands();
  await hands.click(section(page, "Definitions"));
  await hands.click(page.getByRole("region", { name: "Classes" }).getByRole("button", { name: /^Target/ }));
  await expect(details(page).getByRole("button", { name: "Browse 24 records" })).toBeVisible();
  await expect(details(page)).toContainText("Recorded receptor link");
  expect(hands.count).toBeLessThanOrEqual(8);
  // Nothing on this page can change a definition.
  await expect(page.getByRole("button", { name: /edit|save|suggest/i })).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Saved views" })).toBeVisible();
});

test("a question in plain words is answered in at most twelve steps, and asks back when it is unclear", async ({ page, as }) => {
  await as("Reader");
  const hands = new Hands();
  await hands.click(section(page, "Ask"));
  await hands.type(page.getByLabel("In your own words"), "Which targets have at least 14 receptors?");
  await hands.click(page.getByRole("main").getByRole("button", { name: "Ask", exact: true }));
  await expect(page.getByRole("alert")).toContainText("Which one do you mean?");
  await hands.click(page.getByRole("button", { name: "Target records with at least 14 Recorded receptor links to Receptor records" }));
  await expect(question(page)).toHaveText("Target records with at least 14 Recorded receptor links to Receptor records");
  await expect(answer(page).getByRole("row", { name: /Target 014/ })).toContainText("26");
  await page.getByText("Show the request").click();
  await expect(page.locator("pre")).toContainText("\"op\": \"pattern\"");
  await page.keyboard.press("Escape");
  await hands.click(answer(page).getByRole("button", { name: "Target 014" }));
  await expect(details(page).getByRole("heading", { name: "Target 014" })).toBeVisible();
  expect(hands.count).toBeLessThanOrEqual(12);
});

test("the graph always says when something is left out, and the table shows the same", async ({ page, as }) => {
  await as("Reader");
  await openTarget(page);
  await expect(details(page)).toContainText("25 of 26 shown. Show 1 more");
  const rows = await table(page);
  await expect(rows).toContainText("Recorded receptor link: showing 25 of 26");
  await expect(rows.getByRole("table", { name: "25 links" }).getByRole("row")).toHaveCount(26);
  await rows.getByRole("button", { name: "Show 1 more" }).click();
  await expect(rows.getByRole("table", { name: "26 links" })).toBeVisible();
  await expect(rows).not.toContainText("showing");
  await expect(details(page)).toContainText("All shown");
});

test("undo, redo, taking things off and arranging leave the rest alone", async ({ page, as }) => {
  await as("Reader");
  await openTarget(page);
  await details(page).getByRole("button", { name: /^Includes peptide/ }).click();
  await expect(graph(page, "27 records and 26 links")).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(graph(page, "26 records and 25 links")).toBeVisible();
  await page.getByRole("button", { name: "Redo" }).click();
  await details(page).getByRole("button", { name: "Take Recorded receptor link off the graph" }).click();
  await expect(graph(page, "2 records and 1 link")).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).click();
  await page.getByLabel("Arrange").selectOption("In columns");
  await expect(graph(page, "27 records and 26 links")).toBeVisible();
});

test("a path between two records is shown step by step", async ({ page, as }) => {
  await as("Reader");
  await openTarget(page);
  await page.getByRole("button", { name: "Find a path" }).click();
  await page.getByLabel("Second record").fill("orf 006");
  await page.getByRole("dialog").getByRole("button", { name: /Antigen ORF 006/ }).click();
  await page.getByRole("button", { name: "Find the path" }).click();
  await expect(details(page).getByRole("listitem")).toHaveText([/^Target 014.*Includes peptide/, /^Peptide 042.*Derived from/, /^Antigen ORF 006/]);
  await expect(details(page)).toContainText("not a new fact");
});

test("a chain of links explains every step, and says where calculation stops", async ({ page, as }) => {
  await as("Reader");
  await find(page, "collection 01");
  await expect(details(page)).toContainText("Calculation limit.");
  await details(page).getByRole("button", { name: /^Contained in/ }).first().click();
  await (await table(page)).getByRole("row", { name: /Collection 01 Contained in Collection 05/ }).getByRole("button", { name: "Why?" }).click();
  await expect(details(page).getByRole("listitem")).toHaveCount(5);
  await expect(details(page).getByRole("listitem").nth(3)).toContainText("Collection 04");
});

test("missing, repeated and uncertain links are context, and a class can be calculated", async ({ page, as }) => {
  await as("Reader");
  await find(page, "target 015");
  await expect(details(page)).toContainText("Missing in the source. No allele is recorded for this target.");
  await find(page, "target 014");
  await expect(details(page)).toContainText("Repeated in the source.");
  await expect(details(page)).toContainText("Uncertain.");
  await find(page, "receptor 025");
  await expect(details(page)).toContainText("Calculated from Record set A");
  await details(page).getByRole("button", { name: "Why?" }).first().click();
  await expect(details(page)).toContainText("Leads to");
});

test.describe("readers with different access", () => {
  test("each see their own numbers, and nothing hints at the rest", async ({ page, as }) => {
    await as("Reader");
    await search(page).fill("receptor 027");
    await expect(results(page)).toContainText("No record is called “receptor 027”.");
    await search(page).fill("receptor 999");
    await expect(results(page)).toContainText("No record is called “receptor 999”.");
    await find(page, "target 014");
    await expect(details(page).getByRole("button", { name: /^Recorded receptor link/ })).toContainText("26");
    await page.getByRole("button", { name: /Up to date/ }).click();
    await expect(page.getByRole("dialog")).not.toContainText("Record set B");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page.getByRole("heading", { name: "Procyon demo" })).toBeVisible();
    await expect(page.locator("body")).not.toContainText("Target");

    await as("Reviewer");
    await search(page).fill("receptor 027");
    await expect(results(page).getByRole("status").first()).toHaveText("1 record");
    await find(page, "target 014");
    await expect(details(page).getByRole("button", { name: /^Recorded receptor link/ })).toContainText("27");
  });

  test("someone without access finds nothing, and is told what to do about it", async ({ page, as }) => {
    await as("Visitor");
    await expect(page.getByRole("heading", { name: "There is nothing here for you yet" })).toBeVisible();
    await expect(search(page)).toHaveCount(0);
    await section(page, "Definitions").click();
    await expect(page.getByText("There are no definitions you can see.")).toBeVisible();
    await section(page, "Ask").click();
    await expect(page.getByRole("heading", { name: "There is nothing to ask about yet" })).toBeVisible();
    await expect(section(page, "Saved views")).toHaveCount(0);
  });

  test("a shared view opens with each reader's own data", async ({ page, as, problems }) => {
    await as("Reviewer");
    await openTarget(page);
    await (await table(page)).getByRole("button", { name: "Show 2 more" }).click();
    await page.getByRole("button", { name: "Save view" }).click();
    await page.getByRole("button", { name: "Save and share a link" }).click();
    const link = await page.getByRole("textbox", { name: "Link" }).inputValue();
    expect(link).toMatch(/^http:\/\/127\.0\.0\.1:8061\/#view=[A-Za-z0-9_-]{43}$/);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("table", { name: "27 links" })).toBeVisible();
    await page.getByRole("button", { name: "Sign out" }).click();

    await as("Reader");
    await page.goto(link);
    await expect(page.getByRole("table", { name: "26 links" })).toBeVisible();
    await expect(page.locator("body")).not.toContainText("Receptor 027");
    expect(page.url()).toBe("http://127.0.0.1:8061/");
    await page.goto(link.replace(/.$/, last => last === "A" ? "B" : "A"));
    await expect(page.getByRole("alert")).toContainText("That view isn't available.");
    // The browser notes the 404 for the wrong link, and nothing else.
    expect(problems.pop()).toContain("404 (Not Found)");
  });
});

test("the sign-in page is quiet, and a second link opened in the same tab works", async ({ page, as }) => {
  const asked: string[] = [];
  page.on("request", request => asked.push(new URL(request.url()).pathname));
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Procyon demo" })).toBeVisible();
  await page.waitForTimeout(700);
  expect(asked.filter(path => path === "/session")).toHaveLength(1);
  await as("Reader");
  await expect(page.getByText("Reader", { exact: true })).toBeVisible();
  await as("Reviewer");
  await expect(page.getByText("Reviewer", { exact: true })).toBeVisible();
  await page.goto("/#sign-in=failed");
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.goto("/#code=used");
  await expect(page.getByRole("alert")).toContainText("already been used");
});

test("saved views can be reopened and deleted", async ({ page, as }) => {
  await as("Reader");
  await openTarget(page);
  await page.getByRole("button", { name: "Save view" }).click();
  await page.getByRole("button", { name: "Save for me" }).click();
  await expect(page.getByText("Saved. You can find it under Saved views.")).toBeVisible();
  await page.keyboard.press("Escape");
  await section(page, "Saved views").click();
  const row = page.getByRole("row", { name: /Target 014 1 step.*Only you/ }).first();
  await row.getByRole("button", { name: "Target 014", exact: true }).click();
  await expect(graph(page, "26 records and 25 links")).toBeVisible();
  await section(page, "Saved views").click();
  await expect(row).toBeVisible();
  const before = await page.getByRole("row").count();
  await page.getByRole("button", { name: "Delete the view of Target 014" }).first().click();
  await expect(page.getByRole("row")).toHaveCount(before > 2 ? before - 1 : 0);
});

test("an export holds what is on screen, with its sources", async ({ page, as }) => {
  await as("Reader");
  await openTarget(page);
  const [file] = await Promise.all([page.waitForEvent("download"), page.getByLabel("Export").selectOption("Links as CSV")]);
  const lines = readFileSync(await file.path(), "utf8").trim().split("\r\n");
  expect(lines).toHaveLength(27);
  expect(lines[1]).toMatch(/^Target 014,target014,Target,Recorded receptor link,Receptor 001,receptor001,Receptor,Original,Record set A,2,/);
  expect(lines[26]).toContain("not evidence of safety");
});

test("a release or rollback arrives while someone is exploring, and their steps carry over", async ({ page, as }) => {
  const release = (...args: string[]) => execFileSync(".venv/bin/python", ["-m", "release", ...args, "--to", ".local/releases"]);
  await as("Reader");
  await openTarget(page);
  await expect(details(page)).toContainText("Record set A, version 2");
  try {
    release("rollback");
    // The next questions notice. What is on screen stays until the reader chooses to update.
    await expect(async () => {
      await search(page).fill("");
      await search(page).fill("receptor 026");
      await expect(page.getByText("Your data has been updated since you opened it.")).toBeVisible({ timeout: 700 });
    }).toPass();
    await expect(graph(page, "26 records and 25 links")).toBeVisible();
    await page.getByRole("button", { name: "Update" }).click();
    await expect(details(page)).toContainText("Record set A, version 1");
    await expect(details(page)).toContainText("All shown");
  } finally {
    release("publish", "demo/release-2.json");
  }
});

test("steward proposals leave the definitions alone and give a file to review", async ({ page, as }) => {
  await as("Reviewer");
  await section(page, "Definitions").click();
  await page.getByRole("button", { name: /^Links and attributes/ }).click();
  await page.getByRole("region", { name: "Links and attributes" }).getByRole("button", { name: /^Catalogued in/ }).click();
  await details(page).getByRole("button", { name: "Suggest a change" }).click();
  await page.getByLabel("New text").fill("Listed in");
  await page.getByLabel("Why").fill("Matches the wording our curators use.");
  const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download the file" }).click()]);
  expect(JSON.parse(readFileSync(await file.path(), "utf8"))).toMatchObject({
    kind: "procyon-proposal", term: "cataloguedIn", change: { field: "name", from: "Catalogued in", to: "Listed in" }, basedOn: { graph: "definitions", version: "1" },
  });
  await page.keyboard.press("Escape");
  await expect(details(page).getByRole("heading", { name: "Catalogued in" })).toBeVisible();
});
