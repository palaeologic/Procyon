/** Publishes both releases of the synthetic demo. The older one goes first, so there is something to compare with and to roll back to. */
import { existsSync } from "node:fs";

const python = [".venv/bin/python", "venv/bin/python"].find(existsSync) ?? "python3";
for (const config of ["demo/release-1.json", "demo/release-2.json"]) {
  const { exitCode } = Bun.spawnSync([python, "-m", "release", "publish", config, "--to", ".local/releases"], { stdio: ["ignore", "inherit", "inherit"] });
  if (exitCode) {
    console.error("\nThe demo data wasn't published. If Python can't find a module, set up the release step first: CONTRIBUTING.md says how.");
    process.exit(1);
  }
}
