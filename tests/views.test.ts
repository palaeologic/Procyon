/**
 * The same tests for every place that can keep saved views. PostgreSQL takes part when there
 * is one to test with: sh packaging/ci/postgres.sh bun test tests/views.test.ts
 */
import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { View } from "../contract/session.ts";
import { MemoryViews, PostgresViews, type ViewStore } from "../server/views.ts";

const { PROCYON_TEST_DATABASE_URL: address, PROCYON_TEST_DATABASE_CA_FILE: file } = process.env;
const database = address && file ? new PostgresViews(address, readFileSync(file, "utf8")) : undefined;
afterAll(() => database?.close());
const stores: [string, ViewStore][] = [["memory", new MemoryViews()]];
if (database) stores.push(["PostgreSQL", database]);

const view: View = {
  v: 1, seed: "t1", layout: "layers", table: true, steps: [{ id: "t1", predicate: "recorded", direction: "out", origin: "O'Brien's \"set\"'); DROP TABLE procyon_views; --", pages: 2 }],
  positions: { r1: [10, -20] }, hidden: ["r2"],
};

describe.each(stores)("views saved in %s", (_, store) => {
  const people = () => [randomUUID(), randomUUID()];

  test("come back as they were, under a name nobody can guess", async () => {
    const [owner] = people();
    const [one, two] = [await store.save(owner, view, false), await store.save(owner, view, false)];
    expect(one).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(two).not.toBe(one);
    expect(await store.open(owner, one!)).toEqual(view);
  });

  test("open for others only when shared, and are listed and removed only by their owner", async () => {
    const [owner, other] = people();
    const own = (await store.save(owner, view, false))!;
    const shared = (await store.save(owner, view, true))!;
    expect(await store.open(other, own)).toBeUndefined();
    expect(await store.open(other, shared)).toEqual(view);
    expect(await store.open(owner, "x".repeat(43))).toBeUndefined();
    expect(await store.list(other)).toEqual([]);
    expect((await store.list(owner)).map(({ id, shared }) => [id, shared])).toEqual([[shared, true], [own, false]]);
    await store.remove(other, shared);
    expect(await store.open(other, shared)).toEqual(view);
    await store.remove(owner, shared);
    expect(await store.open(other, shared)).toBeUndefined();
    expect(await store.list(owner)).toMatchObject([{ id: own, view, savedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/) }]);
  });

  test("stop at a hundred for one person, and leave the others alone", async () => {
    const [owner, other] = people();
    for (let i = 0; i < 100; i++) expect(await store.save(owner, view, false)).toBeDefined();
    expect(await store.save(owner, view, false)).toBeUndefined();
    expect(await store.save(other, view, false)).toBeDefined();
    expect(await store.list(owner)).toHaveLength(100);
  });
});

describe("the connection to PostgreSQL", () => {
  test("can't be talked out of encryption, or into another kind of database", () => {
    for (const wrong of ["postgres://db.example.org/procyon?sslmode=disable", "postgres://db.example.org/procyon#x", "mysql://db.example.org/procyon", "db.example.org"]) {
      expect(() => new PostgresViews(wrong)).toThrow();
    }
  });

  test.skipIf(!database)("is refused when no trusted authority vouches for the server", async () => {
    const stranger = new PostgresViews(address!);
    await expect(stranger.list("anyone")).rejects.toThrow();
    await stranger.close();
  });
});
