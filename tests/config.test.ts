import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BadSettings, hostConfig } from "../server/config.ts";
import { place } from "../server/demo.ts";
import { whereabouts } from "../server/log.ts";

const directory = mkdtempSync(join(tmpdir(), "procyon-test-"));
afterAll(() => rmSync(directory, { recursive: true }));
const good = {
  PROCYON_ORIGIN: "https://explorer.example.org", PROCYON_ISSUER: "https://identity.example.org/realm", PROCYON_CLIENT_ID: "explorer",
  PROCYON_CLIENT_SECRET: "s3cret", PROCYON_RELEASES: "/releases", PROCYON_POLICY: "/policy.json", PROCYON_ACCESS_FILE: "/access.json",
};
const wrong = (change: Record<string, string | undefined>) => {
  try {
    hostConfig({ ...good, ...change });
    return [];
  } catch (error) {
    expect(String(error)).not.toContain("s3cret");
    return (error as BadSettings).settings;
  }
};

describe("settings for a deployment", () => {
  test("default to the safest choice", () => {
    const config = hostConfig(good);
    expect(config).toMatchObject({ listen: { hostname: "127.0.0.1", port: 8060 }, isolation: "dedicated", sessionMinutes: 60 });
    expect([config.database, config.pins, config.notice]).toEqual([undefined, undefined, undefined]);
  });

  test("have no default sign-in, release or policy", () => {
    for (const name of Object.keys(good).filter(name => name !== "PROCYON_ACCESS_FILE")) expect(wrong({ [name]: undefined })).toContain(name);
  });

  test("name either releases or live databases, never both", () => {
    const live = { PROCYON_RELEASES: undefined, PROCYON_LIVE: "/config/live.json" };
    expect(hostConfig({ ...good, ...live })).toMatchObject({ live: "/config/live.json", releases: undefined });
    expect(hostConfig(good).live).toBeUndefined();
    expect(wrong({ PROCYON_LIVE: "/config/live.json" })).toEqual(["PROCYON_LIVE", "PROCYON_RELEASES"]);
    // Nobody approves what nobody releases.
    expect(wrong({ ...live, PROCYON_PINS: "/config/pins.txt" })).toEqual(["PROCYON_LIVE", "PROCYON_PINS"]);
    expect(wrong({ ...live, PROCYON_LIVE: "" })).toEqual(["PROCYON_RELEASES"]);
  });

  test("need no access rules, but rules that are only half there never open everything", () => {
    expect(hostConfig({ ...good, PROCYON_ACCESS_FILE: undefined }).access).toBeUndefined();
    expect(hostConfig(good).access).toEqual({ file: "/access.json" });
    for (const half of [{ PROCYON_ACCESS_FILE: "" }, { PROCYON_ACCESS_FILE: undefined, PROCYON_ACCESS_URL: "" },
      { PROCYON_ACCESS_FILE: undefined, PROCYON_ACCESS_TOKEN: "s3cret" }, { PROCYON_ACCESS_FILE: undefined, PROCYON_ACCESS_TOKEN_FILE: "/none" }]) expect(wrong(half)).toContain("PROCYON_ACCESS_FILE");
  });

  test("that are wrong, contradictory or misspelt stop the server, by name only", () => {
    expect(wrong({ PROCYON_ORIGIN: "http://explorer.example.org" })).toEqual(["PROCYON_ORIGIN"]);
    expect(wrong({ PROCYON_ORIGIN: "https://explorer.example.org/path" })).toEqual(["PROCYON_ORIGIN"]);
    expect(wrong({ PROCYON_ISOLATION: "none" })).toEqual(["PROCYON_ISOLATION"]);
    expect(wrong({ PROCYON_ISOLATON: "workers" })).toEqual(["PROCYON_ISOLATON"]);
    expect(wrong({ PROCYON_SESSION_MINUTES: "100000" })).toEqual(["PROCYON_SESSION_MINUTES"]);
    expect(wrong({ PROCYON_LISTEN: "8060" })).toEqual(["PROCYON_LISTEN"]);
    expect(wrong({ PROCYON_DATABASE_URL: "postgres://procyon:s3cret@db.example.org/procyon?sslmode=disable" })).toEqual(["PROCYON_DATABASE_URL"]);
    expect(wrong({ PROCYON_ACCESS_URL: "https://permissions.example.org" })).toContain("PROCYON_ACCESS_FILE");
    expect(wrong({ PROCYON_ACCESS_FILE: undefined, PROCYON_ACCESS_URL: "https://permissions.example.org" })).toEqual(["PROCYON_ACCESS_TOKEN"]);
  });

  test("can come from files, which suits secrets", () => {
    const file = join(directory, "secret");
    writeFileSync(file, "from a file\n");
    expect(hostConfig({ ...good, PROCYON_CLIENT_SECRET: undefined, PROCYON_CLIENT_SECRET_FILE: file }).provider.clientSecret).toBe("from a file");
    expect(wrong({ PROCYON_CLIENT_SECRET_FILE: file })).toEqual(["PROCYON_CLIENT_SECRET"]);
    expect(wrong({ PROCYON_CLIENT_SECRET: undefined, PROCYON_CLIENT_SECRET_FILE: join(directory, "none") })).toEqual(["PROCYON_CLIENT_SECRET"]);
  });
});

test("the demo starts on this computer only, and never beside real settings", () => {
  expect(place(["--local"], {}, false).hostname).toBe("127.0.0.1");
  expect(place(["--container"], {}, true)).toEqual({ hostname: "0.0.0.0", releases: "/releases" });
  expect(() => place([], {}, false)).toThrow();
  expect(() => place(["--local", "--open"], {}, false)).toThrow();
  expect(() => place(["--container"], {}, false)).toThrow();
  expect(() => place(["--local"], { NODE_ENV: "production" }, false)).toThrow();
  expect(() => place(["--local"], { PROCYON_RELEASES: "/releases" }, false)).toThrow();
});

test("an unexpected error is logged by where it happened, never by what it said", () => {
  const said = whereabouts(new Error("Target 014 is a secret"));
  expect(said).toStartWith("Error at ");
  expect(said).toContain("config.test.ts");
  expect(said).not.toContain("secret");
  expect(said).not.toContain(import.meta.dir);
});
