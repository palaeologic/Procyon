import { readFileSync } from "node:fs";
import { secureUrl, type Provider } from "./signin.ts";
import { plainAddress } from "./views.ts";

export interface HostConfig {
  listen: { hostname: string; port: number };
  provider: Provider;
  /** A release directory, or a file that names live databases. One server never shows both. */
  releases?: string;
  live?: string;
  policy: string;
  pins?: string;
  /** Without rules, everyone who signs in may see everything. */
  access?: { file: string } | { url: URL; token: string };
  database?: { address: string; authority?: string };
  title: string;
  notice?: string;
  isolation: "dedicated" | "workers";
  sessionMinutes: number;
}

/** Names the settings to look at. It never repeats a value, which could be a secret. */
export class BadSettings extends Error {
  constructor(readonly settings: string[]) {
    super("Check these settings: " + settings.join(", "));
  }
}

const PREFIX = "PROCYON_";
const NAMES = [
  "ORIGIN", "LISTEN", "ISSUER", "ISSUER_ORIGINS", "CLIENT_ID", "CLIENT_SECRET", "RELEASES", "LIVE", "POLICY", "PINS",
  "ACCESS_FILE", "ACCESS_URL", "ACCESS_TOKEN", "DATABASE_URL", "DATABASE_CA_FILE", "TITLE", "NOTICE", "ISOLATION", "SESSION_MINUTES",
];
const SECRETS = ["CLIENT_SECRET", "ACCESS_TOKEN", "DATABASE_URL"];

/** Reads every setting, and refuses to start on one that is missing, wrong or misspelt. */
export function hostConfig(env: Record<string, string | undefined>): HostConfig {
  const wrong = new Set<string>();
  const known = new Set([...NAMES, ...SECRETS.map(name => name + "_FILE")]);
  for (const name of Object.keys(env)) {
    if (name.startsWith(PREFIX) && !known.has(name.slice(PREFIX.length))) wrong.add(name);
  }
  function read<T>(name: string, use: (value: string) => T, fallback?: () => T): T {
    try {
      const file = SECRETS.includes(name) ? env[PREFIX + name + "_FILE"] : undefined;
      const value = env[PREFIX + name];
      if (file && value) throw new Error("Given twice");
      const text = file ? readFileSync(file, "utf8").trim() : value;
      if (text) return use(text);
      if (fallback) return fallback();
      throw new Error("Missing");
    } catch {
      wrong.add(PREFIX + name);
      return undefined as T;
    }
  }
  const itself = (value: string) => value;
  const absent = () => undefined;
  const site = (value: string) => {
    if (secureUrl(value).origin !== value) throw new Error("Not an origin");
    return value;
  };
  const [accessFile, accessUrl] = [env[PREFIX + "ACCESS_FILE"], env[PREFIX + "ACCESS_URL"]];
  const token = ["ACCESS_TOKEN", "ACCESS_TOKEN_FILE"].some(name => env[PREFIX + name] !== undefined);
  // Rules that are empty or only half there are a mistake, and must not open everything.
  if (accessFile && accessUrl || accessFile === "" || accessUrl === "" || token && !accessUrl) [PREFIX + "ACCESS_FILE", PREFIX + "ACCESS_URL"].forEach(name => wrong.add(name));
  const live = read<string | undefined>("LIVE", itself, absent);
  // Nobody releases what is live, so there is nothing to approve either.
  if (live) for (const name of ["RELEASES", "PINS"]) if (env[PREFIX + name]) wrong.add(PREFIX + name).add(PREFIX + "LIVE");
  const config: HostConfig = {
    listen: read("LISTEN", address, () => ({ hostname: "127.0.0.1", port: 8060 })),
    provider: {
      origin: read("ORIGIN", site), issuer: read("ISSUER", value => secureUrl(value) && value),
      clientId: read("CLIENT_ID", itself), clientSecret: read("CLIENT_SECRET", itself),
      origins: read("ISSUER_ORIGINS", value => value.split(",").map(one => site(one.trim())), () => []),
    },
    releases: read("RELEASES", itself, live ? absent : undefined), live, policy: read("POLICY", itself), pins: read("PINS", itself, absent),
    access: accessUrl ? { url: read("ACCESS_URL", secureUrl), token: read("ACCESS_TOKEN", itself) } : accessFile ? { file: accessFile } : undefined,
    title: read("TITLE", itself, () => "Procyon"), notice: read("NOTICE", itself, absent),
    isolation: read("ISOLATION", value => {
      if (value !== "dedicated" && value !== "workers") throw new Error("Unknown");
      return value;
    }, () => "dedicated"),
    sessionMinutes: read("SESSION_MINUTES", value => {
      if (!/^\d+$/.test(value) || Number(value) < 5 || Number(value) > 720) throw new Error("Out of range");
      return Number(value);
    }, () => 60),
  };
  const database = read<string | undefined>("DATABASE_URL", plainAddress, absent);
  const authority = read<string | undefined>("DATABASE_CA_FILE", path => readFileSync(path, "utf8"), absent);
  if (database) config.database = { address: database, authority };
  if (wrong.size) throw new BadSettings([...wrong].sort());
  return config;
}

function address(value: string) {
  const [, hostname, port] = /^(\[[0-9a-f:]+\]|[A-Za-z0-9.-]+):(\d{1,5})$/i.exec(value) ?? [];
  if (!hostname || Number(port) > 65_535) throw new Error("Not an address");
  return { hostname: hostname.replace(/^\[|\]$/g, ""), port: Number(port) };
}
