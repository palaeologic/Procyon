/** Runs an app once for all browser tests that need it, and signs readers in the way a person would. */
import { spawn, type ChildProcess } from "node:child_process";
import { test as base, expect, type Page } from "@playwright/test";

export type Person = "Reader" | "Reviewer" | "Visitor";

export class Demo {
  private readonly process: ChildProcess;
  private readonly links = new Map<string, string>();
  private output = "";

  constructor(script: string[], private readonly people: number) {
    const { NODE_ENV: _, ...env } = process.env;
    this.process = spawn("bun", script, { env, stdio: ["ignore", "pipe", "pipe"] });
    const read = (data: Buffer) => {
      this.output += data;
      for (const [, person, link] of data.toString().matchAll(/^ {2}(\w+)\s+(http:\S+)/gm)) this.links.set(person, link);
    };
    this.process.stdout!.on("data", read);
    this.process.stderr!.on("data", read);
  }

  async ready() {
    await expect.poll(() => this.links.size, { message: () => this.output, timeout: 15_000 } as object).toBe(this.people);
  }

  /** Opens a one-time link, and waits until the next one has been printed. */
  async signIn(page: Page, person: Person) {
    const link = this.links.get(person)!;
    await page.goto(link);
    await page.getByRole("navigation", { name: "Sections" }).waitFor();
    await expect.poll(() => this.links.get(person)).not.toBe(link);
  }

  stop() {
    this.process.kill();
  }
}

/** Tests of one app: how to start it, where it is, and how many people it prints a link for. */
const testsOf = (script: string[], origin: string, people: number) => base.extend<{ as: (person: Person) => Promise<void>; problems: string[] }, { demo: Demo }>({
  baseURL: origin,
  demo: [async ({}, use) => {
    const demo = new Demo(script, people);
    await demo.ready();
    await use(demo);
    demo.stop();
  }, { scope: "worker" }],
  /** Anything the browser complains about fails the test, blocked styles and scripts included. */
  problems: [async ({ page }, use) => {
    const problems: string[] = [];
    page.on("pageerror", error => problems.push(String(error)));
    page.on("console", message => { if (["error", "warning"].includes(message.type())) problems.push(message.text()); });
    page.on("request", request => { if (![origin + "/", "data:", "blob:"].some(start => request.url().startsWith(start))) problems.push("Went elsewhere: " + request.url()); });
    await use(problems);
    // Before signing in, the first check is answered with 401. That one is expected.
    expect(problems.filter(problem => !problem.includes("401 (Unauthorized)"))).toEqual([]);
  }, { auto: true }],
  as: async ({ page, demo }, use) => { await use(person => demo.signIn(page, person)); },
});
export const test = testsOf(["server/demo.ts", "--local"], "http://127.0.0.1:8061", 3);
/** The invented survey has what the demo lacks: numbers, places and a long chain. */
export const surveyTest = testsOf(["tests/survey/start.ts"], "http://127.0.0.1:8064", 2);
export { expect };
