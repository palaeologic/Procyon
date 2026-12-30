import { readFile } from "node:fs/promises";
import { Catalog, HostAccess, MountedRelease, secureUrl, validId } from "./access.ts";
import { identityProvider } from "./auth.ts";
import { application, listen } from "./app.ts";
import { PgViews } from "./views.ts";

function required(key: string) {
  const value = process.env["PROCYON_" + key];
  if (!value) throw Error("Missing host setting " + key);
  return value;
}

async function start() {
  if (process.env.PROCYON_DEMO) throw Error("No personas in host mode");
  const origin = required("ORIGIN");
  const auth = await identityProvider(origin, required("ISSUER"), required("CLIENT_ID"), required("CLIENT_SECRET"));
  const source = new MountedRelease(required("RELEASE_DIR"), required("PIN"), process.env.PROCYON_PREVIOUS_PIN);
  const remote = process.env.PROCYON_ACCESS_URL;
  const file = process.env.PROCYON_CATALOG;
  if (!!remote === !!file) throw Error("Choose exactly one access provider");
  const access = remote ? new HostAccess(secureUrl(remote), required("ACCESS_TOKEN"))
    : new Catalog(async () => JSON.parse(await readFile(file!, "utf8")));
  const prohibited = JSON.parse(await readFile(required("POLICY"), "utf8")).prohibited;
  if (!Array.isArray(prohibited) || !prohibited.length || !prohibited.every(validId)) throw Error("Invalid policy");
  const views = process.env.PROCYON_POSTGRES ? new PgViews(process.env.PROCYON_POSTGRES) : undefined;
  const title = process.env.PROCYON_TITLE ?? "Procyon";
  const app = await application({ origin, auth, access, source, prohibited, views, title });
  listen(app, 8060);
}

start().catch(() => { console.error("Host startup refused. Check provider, release and policy configuration."); process.exitCode = 1; });
