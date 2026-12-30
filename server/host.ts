/** Procyon Explorer for a real deployment. Every setting is described in docs/deploy.md. */
import { join } from "node:path";
import { CatalogFile, Everyone, PermissionService, type AccessProvider } from "./access.ts";
import { application, listen } from "./app.ts";
import { BadSettings, hostConfig, type HostConfig } from "./config.ts";
import { readAssets } from "./http.ts";
import { report, whereabouts } from "./log.ts";
import { Pool } from "./pool.ts";
import { readPolicy, ReleaseDirectory, Unusable, type ReleaseSource } from "./releases.ts";
import { Sessions } from "./sessions.ts";
import { providerSignIn } from "./signin.ts";
import { PostgresViews } from "./views.ts";

/** The built app sits beside the built server. From source, it is in dist. */
export const webDirectory = join(import.meta.dir, import.meta.url.endsWith(".ts") ? "../dist/web" : "../web");

async function start() {
  const config = hostConfig(process.env);
  const releases = new ReleaseDirectory(config.releases, report, { pins: config.pins });
  const policy = await readPolicy(config.policy);
  await releases.live();
  const pool = new Pool({ file: digest => releases.file(digest), policy, report });
  const server = listen(application({
    origins: [config.provider.origin], signIn: await providerSignIn(config.provider), releases, pool, report,
    access: rules(config.access, releases),
    sessions: new Sessions(config.sessionMinutes), assets: readAssets(webDirectory),
    views: config.database && new PostgresViews(config.database.address, config.database.authority),
    title: config.title, notice: config.notice, isolation: config.isolation,
  }), config.listen.hostname, config.listen.port);
  report("started", config.access ? `${config.isolation} isolation` : "No access rules: everyone who signs in can read every graph");
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => void server.stop().then(() => { pool.close(); process.exit(0); }));
  }
}

function rules(access: HostConfig["access"], releases: ReleaseSource): AccessProvider {
  if (!access) return new Everyone(releases);
  return "url" in access ? new PermissionService(access.url, access.token) : new CatalogFile(access.file);
}

if (import.meta.main) {
  start().catch((error: unknown) => {
    report("not-started", error instanceof BadSettings || error instanceof Unusable ? error.message : whereabouts(error));
    process.exit(1);
  });
}
