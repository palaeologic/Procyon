import { mkdir, writeFile, rename, chmod } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import { application, listen } from "./app.ts";
import { Catalog, MountedRelease, token, type Decision, type Identity } from "./access.ts";
import type { Authenticator } from "./auth.ts";
import { DemoViews } from "./views.ts";
import policy from "../release/demo/policy.json";

const issuer = "urn:procyon:demo";
const personas = new Map([
  ["Reader", ["schema","a","ca"]],
  ["Reviewer", ["schema","a","ca","b","cb"]],
  ["Visitor", []],
]);

export const demoSource = () => new MountedRelease(".local/releases",
  "8576efac8a4d7f99946fb1ac8f42489e99616d8efefaefbe1576ab17c6fb6cea",
  "288ab449af95f446568ab1d48cde5857d1b8db1cc6057079aff8a206d790b374");

export const demoAccess = () => new Catalog(async () => [...personas].map(([subject, graphs]) => ({
  issuer, subject, graphs, capabilities: ["read","save","share","history","propose","export"], revision: "demo",
} satisfies Identity & Decision)));

export async function codes(save: (codes: Record<string,string>) => Promise<void>): Promise<Authenticator> {
  const values = Object.fromEntries([...personas.keys()].map(name => [name, token()]));
  await save(values);
  return { mode: "local", async finish(_url, _flow, provided) {
    const subject = Object.keys(values).find(name => values[name] === provided);
    if (!subject) return;
    values[subject] = token();
    await save(values);
    return { issuer, subject, until: Date.now() + 1_800_000 };
  }};
}

export function demoMode(env: NodeJS.ProcessEnv, arg?: string) {
  if (env.NODE_ENV === "production" || env.CI || !["--local", "--socket"].includes(arg ?? "") ||
      Object.keys(env).some(k => k.startsWith("PROCYON_"))) throw Error("Local demo only");
  return arg === "--socket" ? "/run/demo/app.sock" : undefined;
}

async function start() {
  const socket = demoMode(process.env, process.argv[2]);
  if (socket && Object.values(networkInterfaces()).flat().some(n => n && !n.internal))
    throw Error("Container requires network isolation");
  const directory = socket ? "/run/demo" : ".local/demo";
  await mkdir(directory, { recursive:true, mode:0o700 });
  await chmod(directory, 0o700);
  const auth = await codes(async values => {
    const path = directory + "/" + token();
    await writeFile(path, JSON.stringify(values,null,2), { flag:"wx", mode:0o600 });
    await rename(path, directory + "/codes.json");
  });
  const origin = "http://127.0.0.1:8061";
  const app = await application({ origin, auth, source: demoSource(), access: demoAccess(),
    views: new DemoViews(), prohibited: policy.prohibited, start: policy.start, title:"Procyon" });
  listen(app, 8061, socket);
  console.log("Local demo ready. Open " + origin + " and use a one-time code from " + directory + "/codes.json.");
}

if (import.meta.main) start().catch(() => {
  console.error("Demo refused. Check local mode, synthetic release pins and private code directory.");
  process.exitCode = 1;
});
