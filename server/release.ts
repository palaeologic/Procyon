/** Runs the release step, which is Python, with the environment that CONTRIBUTING.md sets up. */
import { existsSync } from "node:fs";

const python = [".venv/bin/python", "venv/bin/python"].find(existsSync) ?? "python3";

/** Says whether it worked. Its messages go straight to the terminal, and never quote data. */
export async function release(...args: string[]): Promise<boolean> {
  const { exited } = Bun.spawn([python, "-m", "release", ...args], { stdio: ["ignore", "inherit", "inherit"] });
  return await exited === 0;
}
