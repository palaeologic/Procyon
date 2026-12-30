/**
 * Starts the app on the invented survey, for browser tests and for anyone who wants to look at
 * totals, long paths and the map. It publishes the records first, the way real ones are.
 *
 *   bun run build && bun tests/survey/start.ts
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import policy from "../../demo/policy.json";
import type { Policy } from "../../contract/release.ts";
import type { AccessCatalog } from "../../contract/session.ts";
import { resolve as decide } from "../../server/access.ts";
import { application, listen } from "../../server/app.ts";
import { webDirectory } from "../../server/host.ts";
import { readAssets } from "../../server/http.ts";
import { report } from "../../server/log.ts";
import { Pool } from "../../server/pool.ts";
import { ReleaseDirectory } from "../../server/releases.ts";
import { Sessions } from "../../server/sessions.ts";
import { demoSignIn } from "../../server/signin.ts";
import { MemoryViews } from "../../server/views.ts";
import { BASE, survey } from "./data.ts";

const ORIGIN = "http://127.0.0.1:8064", ISSUER = "urn:procyon:survey", AT = "2026-12-30T09:00:00Z";
const folder = mkdtempSync(join(tmpdir(), "procyon-survey-"));
process.on("exit", () => rmSync(folder, { recursive: true, force: true }));
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => process.exit(0));

const graph = (id: string, role: string, origin: string, more = {}) =>
  ({ id, role, origin, audience: id === "definitions" ? "common" : id, version: "1", sourceAt: AT, files: [{ path: id + ".nt" }], ...more });
const records = (id: string, origin: string) => graph(id, "records", origin, { ontology: "definitions", conclusions: { id: id + "-calculated", origin: `Calculated from ${origin}` } });
for (const [name, text] of Object.entries(survey())) writeFileSync(join(folder, name + ".nt"), text);
writeFileSync(join(folder, "release.json"), JSON.stringify({
  v: 1, release: "survey", mapping: "1.0", namespaces: { [BASE + "id/"]: "", [BASE + "terms#"]: "" },
  policy: resolve("demo/policy.json"), shapes: resolve("demo/shapes.ttl"), rules: ["subproperty", "subclass", "domain", "range"], freshDays: 365,
  graphs: [graph("definitions", "ontology", "Definitions"), records("samples", "Survey"), records("partner", "Partner survey")],
}));
const { exitCode, stderr } = Bun.spawnSync([".venv/bin/python", "-m", "release", "publish", join(folder, "release.json"), "--to", join(folder, "releases")]);
if (exitCode) throw new Error("The survey wasn't published: " + stderr.toString());

const everyone = ["definitions", "samples", "samples-calculated"];
const people: AccessCatalog = {
  v: 1, roles: { scientist: ["read", "save", "share", "export", "history"] },
  audiences: { open: everyone, all: [...everyone, "partner", "partner-calculated"] },
  people: [["Reader", "open"], ["Reviewer", "all"]].map(([subject, audience]) => ({ issuer: ISSUER, subject, roles: ["scientist"], audiences: [audience] })),
};
const releases = new ReleaseDirectory(join(folder, "releases"), report);
const pool = new Pool({ file: digest => releases.file(digest), policy: policy as Policy, report });
listen(application({
  origins: [ORIGIN], releases, pool, report, sessions: new Sessions(60), views: new MemoryViews(), assets: readAssets(webDirectory),
  signIn: demoSignIn(ISSUER, ["Reader", "Reviewer"], (person, code) => console.log(`  ${person.padEnd(9)} ${ORIGIN}/#code=${code}`)),
  access: { decide: who => Promise.resolve(decide(people, who)) }, title: "Procyon survey", start: "Sample-1", isolation: "workers",
}), "127.0.0.1", 8064);
