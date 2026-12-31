/** The Query section: the editor, running and stopping queries, where an answer leads, and tokens for programs. */
import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, test } from "./demo";
import { answer, details, section } from "./parts";
import { check } from "./rules";

const box = (page: Page, language = "SPARQL") => page.getByRole("textbox", { name: language + " query" });
/** Examples stand where the answer will be. As soon as there is a query, they are a menu above it. */
const cards = (page: Page) => page.getByRole("region", { name: "Examples" }).getByRole("button");
const menu = (page: Page) => page.getByRole("combobox", { name: "Examples" });
async function ask(page: Page, query: string, language = "SPARQL") {
  await page.getByRole("group", { name: "Language" }).getByRole("button", { name: language }).click();
  await box(page, language).fill(query);
  await page.keyboard.press("Control+Enter");
}
const LABEL = "<http://www.w3.org/2000/01/rdf-schema#label>";
/** Counts combinations one by one, for days. */
const ENDLESS = `SELECT (COUNT(*) AS ?n) { ${"abcdefgh".replace(/./g, "?$&1 ?$&2 ?$&3 . ")} }`;

test("a query written by keyboard leads to a record, and is still there afterwards", async ({ page, as }) => {
  await as("Reader");
  await section(page, "Query").click();
  await box(page).focus();
  // Lines stay in place without typing any spaces. Tab leaves the box, as everywhere.
  for (const line of ["SELECT ?record {", "{", `?record ${LABEL} "Target 014"`, "}"]) {
    await page.keyboard.type(line);
    await page.keyboard.press("Enter");
  }
  await page.keyboard.type("}");
  const query = `SELECT ?record {\n  {\n    ?record ${LABEL} "Target 014"\n  }\n}`;
  await expect(box(page)).toHaveValue(query);
  await page.keyboard.press("Tab");
  await expect(box(page)).not.toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(box(page)).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByRole("button", { name: "Run" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(answer(page).getByRole("heading", { name: "1 row" })).toBeVisible();
  await expect(answer(page).getByRole("status").first()).toHaveText(/^1 row in \d+(\.\d+)? seconds?$/);
  await expect(answer(page)).toContainText("https://example.org/procyon/demo/id/target014");
  await answer(page).getByRole("button", { name: "Target 014" }).click();
  await expect(details(page).getByRole("heading", { name: "Target 014" })).toBeVisible();

  await section(page, "Query").click();
  await expect(box(page)).toHaveValue(query);
  await expect(answer(page).getByRole("heading", { name: "1 row" })).toBeVisible();
  // An example takes the place of what was there, and undo brings it back.
  await menu(page).selectOption("Classes, attributes and links you can use");
  await expect(box(page)).toHaveValue(/SELECT \?name \?address \?meaning/);
  await expect(answer(page).getByRole("columnheader")).toHaveText(["name", "address", "meaning"]);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(box(page)).toHaveValue(query);
  // Nothing of it is in the address or kept in the browser.
  expect(page.url()).toBe("http://127.0.0.1:8061/");
  expect(await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, history.state]))).not.toContain("SELECT");
});

test("every example has an answer, and what is in it opens in Explore", async ({ page, as }) => {
  await as("Reader");
  await section(page, "Query").click();
  for (const language of ["SPARQL", "GraphQL"]) {
    await page.getByRole("group", { name: "Language" }).getByRole("button", { name: language }).click();
    await expect(cards(page)).toHaveCount(3);
    await expect(menu(page)).toHaveCount(0);
    const titles = await cards(page).locator("b").allInnerTexts();
    // One click writes the query and shows its answer.
    await cards(page).first().click();
    for (const [i, title] of titles.entries()) {
      if (i) await menu(page).selectOption(title);
      await expect(answer(page).getByRole("heading", { name: language === "SPARQL" ? /^[1-9]\d* rows?$/ : "Answer" })).toBeVisible();
      await expect(page.getByRole("alert")).toHaveCount(0);
    }
    // Whoever empties the field starts anew.
    if (language === "SPARQL") {
      await box(page).fill("");
      await expect(cards(page)).toHaveCount(3);
    }
  }
  await answer(page).getByRole("button", { name: /^target\d+$/ }).first().click();
  await expect(details(page).getByRole("heading", { name: /^Target \d+$/ })).toBeVisible();
  // A graph comes as text, and the addresses in it work too.
  await section(page, "Query").click();
  await ask(page, `DESCRIBE ?record { ?record ${LABEL} "Target 014" }`);
  await answer(page).getByRole("button", { name: "https://example.org/procyon/demo/id/target014", exact: true }).first().click();
  await expect(details(page).getByRole("heading", { name: "Target 014" })).toBeVisible();
});

test("the editor numbers and colours the lines, and sends exactly what was typed", async ({ page, as }) => {
  await as("Reader");
  await section(page, "Query").click();
  const query = `PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>\n\t# <b>Größe</b> 🙂 &amp; ?no "colours" here\n\nSELECT ?name { ?x rdfs:label ?name . FILTER(STRLEN(?name) > 3 && ?name != "${"long ".repeat(40)}") }  \n`;
  const [request] = await Promise.all([page.waitForRequest("**/sparql"), ask(page, query)]);
  expect(request.postData()).toBe(query);
  await expect(answer(page).getByRole("heading", { name: /rows/ })).toBeVisible();
  const copy = page.locator(".editor pre"), painted = (paint: string) => copy.locator(".paint-" + paint).allTextContents();
  expect(await copy.locator(".line").allTextContents()).toEqual(query.split("\n"));
  expect(await painted("keyword")).toEqual(["PREFIX", "SELECT", "FILTER", "STRLEN"]);
  expect(await painted("variable")).toEqual(["?name", "?x", "?name", "?name", "?name"]);
  expect(await painted("comment")).toEqual(['# <b>Größe</b> 🙂 &amp; ?no "colours" here']);
  // The letters that someone types into and the coloured ones lie on each other: they start at the same place, and break into the same lines.
  for (const width of [1440, 1200, 1000, 700, 320]) {
    await page.setViewportSize({ width, height: 900 });
    const [start, height, scrolled] = await copy.evaluate(copy => {
      const area = copy.previousElementSibling as HTMLTextAreaElement, lines = [...copy.children].map(line => line.getBoundingClientRect()), letters = document.createRange();
      const { paddingLeft, paddingTop, paddingBottom } = getComputedStyle(area), { left, top } = area.getBoundingClientRect();
      letters.selectNodeContents(copy.children[0].firstChild!);
      const first = letters.getBoundingClientRect();
      Object.assign(area.style, { alignSelf: "start", height: "0" });
      const typed = area.scrollHeight - parseFloat(paddingTop) - parseFloat(paddingBottom);
      Object.assign(area.style, { alignSelf: "", height: "" });
      // It has room for all of its text, so it can't scroll away from the copy.
      area.scrollTo(999, 999);
      return [Math.hypot(first.left - left - parseFloat(paddingLeft), lines[0].top - top - parseFloat(paddingTop)), lines.at(-1)!.bottom - lines[0].top - typed, area.scrollTop + area.scrollLeft];
    });
    expect([width, Math.round(start), Math.round(height), scrolled]).toEqual([width, 0, 0, 0]);
  }
  // With the system's own colours, the field shows its letters itself.
  const shows = () => page.locator(".editor").evaluate(editor => [getComputedStyle(editor.querySelector("textarea")!).color !== "rgba(0, 0, 0, 0)", getComputedStyle(editor.querySelector(".line")!).visibility === "visible"]);
  expect(await shows()).toEqual([false, true]);
  await page.emulateMedia({ forcedColors: "active" });
  expect(await shows()).toEqual([true, false]);
});

test("the caret stays in view in a long query, and undo works letter by letter", async ({ page, as }) => {
  await as("Reader");
  await section(page, "Query").click();
  const editor = page.locator(".editor"), lines = Array.from({ length: 200 }, (_, i) => `# line ${i + 1}`);
  await box(page).fill(lines.join("\n"));
  await editor.evaluate(editor => editor.scrollTo(0, 0));
  for (const word of ["one", "two", "three"]) {
    await page.keyboard.press("Enter");
    await page.keyboard.type(word);
  }
  await expect(page.locator(".editor .line").last()).toBeInViewport();
  await expect(page.locator(".editor .line").last()).toHaveText("three");
  await expect(page.locator(".editor .line").first()).not.toBeInViewport();
  while ((await box(page).inputValue()) !== lines.join("\n")) await page.keyboard.press("ControlOrMeta+z");
  await expect(page.locator(".editor .line")).toHaveCount(200);

  // Page Down takes the caret along, as in any field. On a Mac that is another key.
  await box(page).evaluate((area: HTMLTextAreaElement) => area.setSelectionRange(0, 0));
  await page.keyboard.press(process.platform === "darwin" ? "Alt+PageDown" : "PageDown");
  const line = () => box(page).evaluate((area: HTMLTextAreaElement) => area.value.slice(0, area.selectionEnd).split("\n").length);
  await expect.poll(line).toBeGreaterThan(20);
  expect(await line()).toBeLessThan(80);
  await expect(page.locator(".editor .line").nth(await line() - 1)).toBeInViewport();
  // The wheel moves the text and its colours together.
  const before = await editor.evaluate(editor => editor.scrollTop);
  await editor.hover();
  await page.mouse.wheel(0, 300);
  await expect.poll(() => editor.evaluate(editor => editor.scrollTop)).toBeGreaterThan(before + 200);
  expect(await box(page).evaluate(area => area.scrollTop)).toBe(0);
});

test("the query and its answer are both in view, and the head of the rows stays in place", async ({ page, as }) => {
  await as("Reader");
  await section(page, "Query").click();
  const rows = answer(page).getByRole("region", { name: "Rows" }), title = answer(page).getByRole("heading", { name: "450 rows" });
  for (const size of [{ width: 1200, height: 818 }, { width: 1000, height: 700 }]) {
    await page.setViewportSize(size);
    await ask(page, `SELECT ?s ?p { ?s ?p ?o } LIMIT 450 # ${size.width}`);
    await expect(title).toBeInViewport({ ratio: 1 });
    await expect(box(page)).toBeInViewport({ ratio: 1 });
    const head = answer(page).getByRole("columnheader").first(), before = await head.boundingBox();
    await expect(rows.locator("tbody tr").nth(3)).toBeInViewport();
    await rows.evaluate(rows => rows.scrollTo(0, 4000));
    await expect(rows.locator("tbody tr").first()).not.toBeInViewport();
    expect(await head.boundingBox()).toEqual(before);
  }
  // On a phone they are below each other, so the page moves to the answer.
  await page.setViewportSize({ width: 320, height: 640 });
  await page.locator("#main").evaluate(main => main.scrollTo(0, 0));
  await ask(page, "SELECT ?s ?p { ?s ?p ?o } LIMIT 450");
  await expect(title).toBeInViewport({ ratio: 1 });
});

/** Chrome reports every refused question on its console. Takes these reports away, so that anything else still fails the test. */
const refused = (problems: string[], ...statuses: number[]) =>
  expect(problems.splice(0).filter(problem => !problem.includes("401"))).toEqual(statuses.map(status => expect.stringContaining(`status of ${status}`)));

test("a mistake is explained with its place", async ({ page, as, problems }) => {
  await as("Reader");
  await section(page, "Query").click();
  await ask(page, "SELECT ?s {\n  ?s a ?type\n  FILTER(?type = )\n}");
  await expect(page.getByRole("alert")).toContainText("The query can't be understood from ) on.");
  const wrong = page.locator(".editor .wrong");
  await expect(wrong).toHaveCount(1);
  await expect(wrong).toHaveText(/^ {2}FILTER\(\?type = \)/);
  await expect(wrong.locator("u")).toHaveText(")");
  await expect(box(page)).toHaveAttribute("aria-invalid", "true");
  await page.getByRole("button", { name: "Go to line 3, column 18" }).click();
  await expect(box(page)).toBeFocused();
  expect(await box(page).evaluate((area: HTMLTextAreaElement) => area.value.slice(area.selectionStart - 2, area.selectionEnd))).toBe("= )");
  // It may be somewhere else as soon as the query changes.
  await page.keyboard.type("5)");
  await expect(wrong).toHaveCount(0);
  await expect(box(page)).not.toHaveAttribute("aria-invalid");
  await expect(answer(page).getByRole("status").first()).toHaveText("No answer, before your last change");
  await ask(page, "{\n  targtes { total }\n}", "GraphQL");
  await expect(page.getByRole("alert")).toContainText('Did you mean "targets"?');
  await expect(page.getByRole("button", { name: "Go to line 2, column 3" })).toBeVisible();
  await ask(page, "# " + "x".repeat(70_000));
  await expect(page.getByRole("alert")).toHaveText("This query is too long. It can have up to 64 KB.");
  await ask(page, "INSERT DATA { <urn:x> <urn:x> <urn:x> }");
  await expect(page.getByRole("alert")).toHaveText("Procyon is for reading. Change the data where it lives.");
  refused(problems, 400, 413, 400);
});

test("a long query can be stopped, and doesn't hold up anything else", async ({ page, as }) => {
  await as("Reader");
  await section(page, "Query").click();
  await ask(page, ENDLESS);
  await expect(answer(page)).toContainText("Running…");
  await section(page, "Definitions").click();
  await page.getByRole("region", { name: "Classes" }).getByRole("button", { name: "Target", exact: true }).click();
  await expect(details(page)).toContainText("records you can see");
  await section(page, "Query").click();
  await expect(answer(page)).toContainText("Running…");
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(answer(page)).toHaveText("Stopped.");
  await expect(box(page)).toBeFocused();
  await ask(page, "ASK {}");
  await expect(answer(page).getByRole("heading", { name: "Yes" })).toBeVisible();
});

test("a long list is shown part by part, and downloaded as a whole", async ({ page, as }) => {
  await as("Reader");
  await section(page, "Query").click();
  await ask(page, "SELECT ?s ?p { ?s ?p ?o } LIMIT 450");
  const rows = answer(page).locator("tbody tr");
  await expect(rows.first()).toBeVisible();
  await expect(answer(page).getByRole("status").last()).toContainText("Showing the first 200 of 450 rows");
  await expect(rows).toHaveCount(200);
  await answer(page).getByRole("button", { name: "Show more" }).click();
  await answer(page).getByRole("button", { name: "Show more" }).click();
  await expect(rows).toHaveCount(450);
  await expect(answer(page).getByRole("button", { name: "Show more" })).toHaveCount(0);
  // Whoever looks at something else in between finds the same rows again.
  await rows.nth(420).scrollIntoViewIfNeeded();
  await section(page, "Explore").click();
  await section(page, "Query").click();
  await expect(rows).toHaveCount(450);
  await expect(rows.nth(420)).toBeInViewport();

  const download = async (name: string) => {
    const [file] = await Promise.all([page.waitForEvent("download"), answer(page).getByRole("button", { name }).click()]);
    return [file.suggestedFilename(), readFileSync(await file.path(), "utf8")];
  };
  // Like every export, it ends with the notice of this deployment.
  const NOTICE = "A recorded connection is not evidence of safety, potency, specificity or clinical suitability.";
  const [name, csv] = await download("Download as CSV");
  expect([name, csv.trimEnd().split("\r\n").length]).toEqual(["procyon-query.csv", 452]);
  // A spreadsheet must not run what a text says. Numbers stay numbers.
  await ask(page, 'SELECT ?a ?b { VALUES (?a ?b) { ("=1+1" -5) ("a, \\"b\\"" 2.5) ("x"@en UNDEF) } }');
  await expect(rows).toHaveCount(3);
  expect(await download("Download as CSV")).toEqual(["procyon-query.csv", `a,b\r\n'=1+1,-5\r\n"a, ""b""",2.5\r\nx,\r\n"${NOTICE}"\r\n`]);
  const [, json] = await download("Download as JSON");
  expect(JSON.parse(json)).toMatchObject({ notice: NOTICE, head: { vars: ["a", "b"] }, results: { bindings: [{ a: { type: "literal", value: "=1+1" } }, {}, { a: { "xml:lang": "en" } }] } });
  await ask(page, `CONSTRUCT { ?s ${LABEL} ?o } { ?s ${LABEL} ?o FILTER(?o = "Target 014") }`);
  await expect(answer(page).getByRole("button", { name: /Turtle/ })).toBeVisible();
  expect(await download("Download as Turtle")).toEqual(["procyon-query.ttl", expect.stringMatching(new RegExp(`^# ${NOTICE}\n<https://example.org/procyon/demo/id/target014> .*"Target 014"`))]);
  await ask(page, '{ record(id: "target014") { label } }', "GraphQL");
  await expect(answer(page)).toContainText('"label": "Target 014"');
  expect(JSON.parse((await download("Download as JSON"))[1])).toEqual({ notice: NOTICE, data: { record: { label: "Target 014" } } });
});

test("a program asks with a token made here, until its owner signs out", async ({ page, as, request }) => {
  await as("Reader");
  await section(page, "Query").click();
  await box(page).fill("ASK { ?s ?p ?o }");
  const programs = page.getByRole("button", { name: "Ask from a program" });
  await programs.click();
  await page.getByRole("button", { name: "Create a token" }).click();
  const token = await page.getByLabel("Your new token").inputValue();
  for (const name of ["curl", "Python"]) await page.getByText("Example with " + name).click();
  const examples = await page.locator("details pre").allInnerTexts();
  expect(examples).toHaveLength(2);
  for (const example of examples) {
    expect(example).toContain("ASK { ?s ?p ?o }");
    expect(example).not.toContain(token);
  }
  const program = () => request.post("/sparql", { headers: { authorization: "Bearer " + token, "content-type": "application/sparql-query", accept: "text/csv" }, data: "ASK { ?s ?p ?o }" });
  expect(await (await program()).text()).toBe("true");
  // It isn't kept in the page either.
  await page.keyboard.press("Escape");
  await expect(programs).toBeFocused();
  await programs.click();
  await expect(page.getByRole("button", { name: "Create a token" })).toBeVisible();
  await expect(page.getByLabel("Your new token")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "Procyon demo" })).toBeVisible();
  expect((await program()).status()).toBe(401);
  await as("Reader");
  await section(page, "Query").click();
  await expect(box(page)).toHaveValue("");
});

test("someone who may not ask isn't offered to", async ({ page, as }) => {
  await as("Visitor");
  await expect(page.getByRole("heading", { name: "There is nothing here for you yet" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: "Query" })).toHaveCount(0);
});

test.describe("accessibility", () => {
  test.use({ bypassCSP: true });

  for (const colorScheme of ["light", "dark"] as const) test(`every state passes the automated rules in ${colorScheme}`, async ({ page, as, problems }) => {
    test.setTimeout(90_000);
    await page.emulateMedia({ colorScheme });
    await as("Reviewer");
    await section(page, "Query").click();
    await expect(cards(page)).toHaveCount(3);
    await check(page, "empty");
    await ask(page, `SELECT ?record ?name { ?record ${LABEL} ?name } LIMIT 300`);
    await expect(answer(page).getByRole("table").getByRole("button").first()).toBeVisible();
    await check(page, "rows");
    await ask(page, "SELECT ?a {\n  ?a ?b }}");
    await expect(page.getByRole("alert")).toBeVisible();
    await check(page, "mistake");
    refused(problems, 400);
    await ask(page, "{ targets(first: 2) { records { id label } } }", "GraphQL");
    await expect(answer(page).getByRole("button", { name: "target001" })).toBeVisible();
    await check(page, "GraphQL");
    await page.getByRole("button", { name: "Ask from a program" }).click();
    await page.getByRole("button", { name: "Create a token" }).click();
    for (const name of ["curl", "Python"]) await page.getByText("Example with " + name).click();
    await expect(page.getByLabel("Your new token")).toBeVisible();
    await check(page, "token and examples for programs");
  });

  for (const font of ["the system's font", "a wide font"]) test(`fits a 320 pixel wide screen, with ${font}, and every control is large enough`, async ({ page, as }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await as("Reader");
    if (font === "a wide font") await page.addStyleTag({ content: "* { font-family: Verdana, 'DejaVu Sans', sans-serif !important; }" });
    await section(page, "Query").click();
    const fits = async () => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
      expect(await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("button, input, textarea, summary")].filter(element => element.offsetParent && !element.matches(".link"))
        .map(element => ({ name: element.innerText || element.getAttribute("aria-label"), box: element.getBoundingClientRect() }))
        .filter(({ box }) => box.width < 24 || box.height < 24).map(({ name, box }) => `${name} ${box.width}x${box.height}`))).toEqual([]);
    };
    await fits();
    await ask(page, `SELECT ?record ?name ?class { ?record ${LABEL} ?name ; a ?class } LIMIT 5`);
    await expect(answer(page).getByRole("table").getByRole("button").first()).toBeVisible();
    await fits();
    await page.getByRole("button", { name: "Ask from a program" }).click();
    await page.getByRole("button", { name: "Create a token" }).click();
    await expect(page.getByLabel("Your new token")).toBeVisible();
    for (const name of ["curl", "Python"]) await page.getByText("Example with " + name).click();
    await fits();
    await page.keyboard.press("Escape");
    await ask(page, "{ targtes { total } }", "GraphQL");
    await expect(page.getByRole("alert")).toBeVisible();
    await fits();
  });
});
