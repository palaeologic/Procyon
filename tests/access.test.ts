import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AccessCatalog } from "../contract/session.ts";
import { CatalogFile, Everyone, NOTHING, PermissionService, resolve } from "../server/access.ts";
import { ReleaseDirectory } from "../server/releases.ts";
import { clean, Directory, people, server } from "./setup.ts";

const reader = { issuer: "urn:test", subject: "Reader" };

test("without rules, everyone who signs in gets everything that is live, and withdrawing a graph still works", async () => {
  const directory = new Directory();
  const releases = new ReleaseDirectory(directory.path, () => {});
  const { signIn } = server({ directory, access: new Everyone(releases) });
  const visitor = await signIn("Visitor");
  expect((await visitor.ask("search", { text: "receptor 99" })).total).toBe(1);
  expect(await (await visitor.call("/session")).json()).toMatchObject({ capabilities: ["read", "save", "share", "export", "history", "propose", "query"] });
  directory.point({ quarantined: ["b", "b-calculated"] });
  expect((await visitor.ask("search", { text: "receptor 99" })).total).toBe(0);
  clean();
});

describe("the access catalog", () => {
  test("gives a person exactly their audiences' graphs and their roles' capabilities", () => {
    expect(resolve(people, reader)).toMatchObject({
      graphs: ["a", "a-calculated", "terms"], capabilities: ["read", "save", "share", "history"],
    });
    expect(resolve(people, { ...reader, subject: "Reviewer" }).capabilities).toEqual(["read", "save", "share", "history", "propose"]);
  });

  test("gives nothing when anything about a person is unclear", () => {
    const change = (person: Partial<AccessCatalog["people"][number]>, more: AccessCatalog["people"] = []): AccessCatalog =>
      ({ ...people, people: [{ ...people.people[0], ...person }, ...more] });
    for (const catalog of [
      change({}, [people.people[0]]), change({ roles: ["scientist", "unknown"] }), change({ audiences: ["standard", "unknown"] }),
      change({ roles: ["constructor"] }), change({ roles: [] }), change({ audiences: [] }), change({ issuer: "urn:other" }),
      { ...people, roles: { ...people.roles, scientist: ["save" as const] } },
    ]) expect(resolve(catalog, reader)).toEqual(NOTHING);
    expect(resolve(people, { ...reader, subject: "reader" })).toEqual(NOTHING);
  });

  test("a change to someone else's access doesn't look like a change to yours", () => {
    const without = { ...people, people: people.people.slice(0, 1) };
    expect(resolve(without, reader).revision).toBe(resolve(people, reader).revision);
  });

  test("is read again when the file changes, and refused as a whole when it isn't valid", async () => {
    const directory = mkdtempSync(join(tmpdir(), "procyon-test-"));
    const file = join(directory, "access.json");
    try {
      const write = (value: unknown) => writeFileSync(file, JSON.stringify(value));
      write(people);
      const catalog = new CatalogFile(file);
      expect((await catalog.decide(reader)).graphs).toHaveLength(3);
      write({ ...people, people: [] });
      expect(await catalog.decide(reader)).toEqual(NOTHING);
      for (const bad of [{ ...people, everyone: true }, { ...people, v: 2 }, { ...people, roles: { scientist: ["everything"] } }, []]) {
        write(bad);
        await expect(catalog.decide(reader)).rejects.toThrow("The access catalog is not valid");
      }
      writeFileSync(file, "{");
      await expect(catalog.decide(reader)).rejects.toThrow();
    } finally {
      rmSync(directory, { recursive: true });
    }
  });
});

describe("a host's permission service", () => {
  const answer = (change = {}) => ({
    v: 1, ...reader, graphs: ["terms", "a"], capabilities: ["read"], revision: "7", expiresAt: new Date(Date.now() + 60_000).toISOString(), ...change,
  });
  let network: { mockRestore: () => void } | undefined;
  afterEach(() => network?.mockRestore());
  function service(reply: () => Response) {
    const asked: Request[] = [];
    const fake = async (input: RequestInfo | URL, init?: RequestInit) => {
      asked.push(new Request(input, init));
      return reply();
    };
    network = spyOn(globalThis, "fetch").mockImplementation(Object.assign(fake, { preconnect: () => {} }));
    return { asked, provider: new PermissionService(new URL("https://permissions.example.org/v1"), "token") };
  }

  test("is asked by issuer and subject only, once for the checks around one answer", async () => {
    const { asked, provider } = service(() => Response.json(answer()));
    const [first, second] = await Promise.all([provider.decide(reader), provider.decide(reader)]);
    expect(first).toMatchObject({ graphs: ["a", "terms"], capabilities: ["read"] });
    expect(second).toEqual(first);
    expect(asked).toHaveLength(1);
    expect(await asked[0].json()).toEqual({ v: 1, ...reader });
    expect(asked[0].headers.get("authorization")).toBe("Bearer token");
    await provider.decide({ ...reader, subject: "Someone else" }).catch(() => undefined);
    expect(asked).toHaveLength(2);
  });

  test("gives no data when its answer is late, broken, expired or about someone else", async () => {
    for (const bad of [answer({ v: 2 }), answer({ subject: "Reviewer" }), answer({ graphs: "*" }), answer({ graphs: ["*"] }),
      answer({ capabilities: ["everything"] }), answer({ extra: 1 }), "text"]) {
      const { provider } = service(() => Response.json(bad));
      await expect(provider.decide(reader)).rejects.toThrow();
      network?.mockRestore();
    }
    const failing = service(() => new Response("", { status: 500 }));
    await expect(failing.provider.decide(reader)).rejects.toThrow();
    network?.mockRestore();
    for (const none of [answer({ expiresAt: "2020-01-01T00:00:00Z" }), answer({ graphs: [] }), answer({ capabilities: ["save"] })]) {
      const { provider } = service(() => Response.json(none));
      expect(await provider.decide(reader)).toEqual(NOTHING);
      network?.mockRestore();
    }
  });

  test("is asked again after an error instead of remembering it", async () => {
    let up = false;
    const { provider } = service(() => up ? Response.json(answer()) : new Response("", { status: 503 }));
    await expect(provider.decide(reader)).rejects.toThrow();
    up = true;
    expect((await provider.decide(reader)).graphs).toHaveLength(2);
  });
});
