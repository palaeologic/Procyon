/** How much memory one index takes: while it loads, and once it has settled. Measured in a process of its own. */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openPolicy } from "../engine/fixture.ts";
import { load } from "../engine/load.ts";
import { ReleaseDirectory } from "../server/releases.ts";
import { writeRelease } from "./release.ts";
import { synthetic } from "./synthetic.ts";

const [first = "500000", second = "1000000"] = process.argv.slice(2);
if (first === "load") {
  const releases = new ReleaseDirectory(second, () => {});
  const { graphs } = await releases.live();
  Bun.gc(true);
  const before = process.memoryUsage().rss;
  const scope = load(graphs.map(entry => ({ entry, file: JSON.parse(readFileSync(releases.file(entry.sha256), "utf8")) })), openPolicy);
  const most = process.memoryUsage().rss - before;
  for (let i = 0; i < 5; i++) {
    Bun.gc(true);
    await Bun.sleep(300);
  }
  const facts = scope.graphs.reduce((sum, { counts }) => sum + counts.facts + counts.values, 0);
  console.log(`${facts.toLocaleString("en")} facts: ${(most / 1e6).toFixed(0)} MB while loading, ${((process.memoryUsage().rss - before) / 1e6).toFixed(0)} MB afterwards`);
} else {
  const root = mkdtempSync(join(tmpdir(), "procyon-bench-"));
  try {
    writeRelease(root, synthetic(Number(first), Number(second)));
    Bun.spawnSync([process.execPath, import.meta.path, "load", root], { stdio: ["ignore", "inherit", "inherit"] });
  } finally {
    rmSync(root, { recursive: true });
  }
}
