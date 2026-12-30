/** Publishes both releases of the synthetic demo. The older one goes first, so there is something to compare with and to roll back to. */
import { release } from "../server/release.ts";

for (const config of ["demo/release-1.json", "demo/release-2.json"]) {
  if (!await release("publish", config, "--to", ".local/releases")) {
    console.error("\nThe demo data wasn't published. If a graph has changed since the live release, delete .local/releases and try again.");
    process.exit(1);
  }
}
