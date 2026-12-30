/** Runs the release step, which is Python, with the environment that CONTRIBUTING.md sets up. */
import { existsSync } from "node:fs";

const python = [".venv/bin/python", "venv/bin/python"].find(existsSync) ?? "python3";

/** Says whether it worked. Its messages go straight to the terminal, and never quote data. */
export async function release(...args: string[]): Promise<boolean> {
  const { exited } = Bun.spawn([python, "-m", "release", ...args], { stdio: ["ignore", "inherit", "inherit"] });
  return await exited === 0;
}

/** Prints nothing, and returns what went wrong. */
export async function problemOf(...args: string[]): Promise<string | undefined> {
  const { exited, stderr } = Bun.spawn([python, "-m", "release", ...args], { stdio: ["ignore", "ignore", "pipe"] });
  const [code, said] = await Promise.all([exited, new Response(stderr).text()]);
  return code === 0 ? undefined : said.trim().replace(/^Refused\. /, "") || "The release step stopped";
}
