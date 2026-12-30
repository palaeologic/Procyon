import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect } from "./demo";

const engine = readFileSync("node_modules/accessibility-checker-engine/ace.js", "utf8");
interface Finding { ruleId: string; value: [string, string]; message: string; path: { dom: string }; snippet: string }

/**
 * IBM's accessibility checker, with its WCAG 2.2 A and AA rules. Automated rules find perhaps
 * half of all problems. It is a script of its own, so a test that uses it needs `bypassCSP`.
 */
export async function check(page: Page, where: string) {
  await page.evaluate(engine);
  const findings = await page.evaluate(async () => {
    const { ace } = window as unknown as { ace: { Checker: new () => { check(node: Document, guidelines: string[]): Promise<{ results: Finding[] }> } } };
    return (await new ace.Checker().check(document, ["WCAG_2_2"])).results;
  });
  const failures = findings.filter(({ value }) => value[0] === "VIOLATION" && value[1] === "FAIL")
    .map(({ ruleId, message, snippet }) => `${where}: ${ruleId}: ${message} ${snippet.slice(0, 160)}`);
  expect(failures).toEqual([]);
}
