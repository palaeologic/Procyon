import { afterAll, describe, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseAddress } from "./address.ts";
import { connect, type Rows } from "./connect.ts";
import { clean, KINDS, lab, make } from "./fixture.ts";
import { all, any, list, name, render, Sql, sql } from "./statement.ts";

afterAll(clean);
const said = (work: () => unknown) => { try { work(); return ""; } catch (error) { return (error as Error).message; } };

describe("an address", () => {
  test("says which database it is, and gives it a name", () => {
    expect(parseAddress("postgres://reader@db.example.org:6543/lab")).toMatchObject({ kind: "postgres", id: "lab", server: { hostname: "db.example.org", port: 6543, database: "lab", username: "reader" } });
    expect(parseAddress("mariadb://db.example.org/my%20lab")).toMatchObject({ kind: "mysql", id: "my-lab", server: { port: 3306, database: "my lab" } });
    expect(parseAddress("old=postgresql://db.example.org/lab").id).toBe("old");
    for (const path of ["sqlite:data/lab.sqlite3", "sqlite://data/lab.sqlite3"]) expect(parseAddress(path)).toMatchObject({ kind: "sqlite", id: "lab", path: "data/lab.sqlite3" });
    expect(parseAddress("sqlite:///srv/lab.db").path).toBe("/srv/lab.db");
  });

  test("of another computer means an encrypted connection to the right one, or a warning", () => {
    for (const [host, tls] of [["db.example.org", { rejectUnauthorized: true }], ["localhost", "prefer"], ["[::1]", "prefer"]] as const) {
      const { server, warning } = parseAddress(`postgres://${host}/lab`);
      expect([server.tls, warning]).toEqual([tls, undefined]);
    }
    for (const [mode, what] of [["disable", "encrypted"], ["prefer", "encrypted"], ["require", "who is at the other end"]]) {
      expect(parseAddress(`mysql://db.example.org/lab?sslmode=${mode}`).warning).toContain(what);
      expect(parseAddress(`mysql://127.0.0.1/lab?sslmode=${mode}`).warning).toBeUndefined();
    }
  });

  test("takes the password from a file or a variable, so that nobody has to type it", () => {
    const file = join(tmpdir(), `procyon-${crypto.randomUUID()}`);
    writeFileSync(file, "from a file\n");
    process.env.PROCYON_TEST_PASSWORD = "from a variable";
    try {
      expect(parseAddress(`postgres://localhost/lab?password_file=${file}`).server.password).toBe("from a file");
      expect(parseAddress("postgres://localhost/lab?password_env=PROCYON_TEST_PASSWORD").server.password).toBe("from a variable");
    } finally {
      delete process.env.PROCYON_TEST_PASSWORD;
      rmSync(file);
    }
  });

  test("that is wrong is refused without being repeated, and so is an option that could allow writing", () => {
    for (const address of ["https://secret.example.org/lab", "secret", "sqlite:", "postgres://secret@", "postgres://localhost/lab?options=-c%20default_transaction_read_only%3Doff%20secret",
      "postgres://localhost/lab?default_transaction_read_only=secret", "postgres://localhost/lab?sslmode=secret", "postgres://localhost/lab?password_file=/secret", "postgres://localhost/lab?sslrootcert=/secret", "postgres://localhost/lab?password_env=SECRET"]) {
      const message = said(() => parseAddress(address));
      expect(message).not.toBe("");
      expect(message.toLowerCase()).not.toContain("secret");
    }
  });
});

test("a statement holds names in quotes and values beside it", () => {
  const statement = sql`SELECT ${name("a.b", 'c"`d')} WHERE ${all([sql`x = ${"'; DROP TABLE y; --"}`, any([sql`z IN (${list([1, 2])})`, any([])])])}`;
  expect(render(statement, "postgres")).toEqual({ text: 'SELECT "a.b"."c""`d" WHERE (x = $1 AND (z IN ($2, $3) OR 1 = 0))', values: ["'; DROP TABLE y; --", 1, 2] });
  expect(render(statement, "mysql").text).toBe('SELECT `a.b`.`c"``d` WHERE (x = ? AND (z IN (?, ?) OR 1 = 0))');
});

describe.each(KINDS)("a connection to %s", kind => {
  const made = make(kind, "connect_test", lab(kind));

  test("can't write, whatever it is asked", async () => {
    const { connection } = await made;
    const before = await connection.rows(sql`SELECT count(*) FROM lab_marker`);
    for (const statement of ["INSERT INTO lab_marker VALUES (99, 'x', 'y')", "UPDATE lab_marker SET name = 'x'", "DELETE FROM lab_marker", "DROP TABLE lab_staining", "CREATE TABLE more (id integer)"]) {
      await expect(connection.rows(new Sql([statement]))).rejects.toThrow("connect_test: ");
      await expect(connection.moment(({ rows }) => rows(new Sql([statement])))).rejects.toThrow("connect_test: ");
    }
    expect(await connection.rows(sql`SELECT count(*) FROM lab_marker`)).toEqual(before);
  });

  test("sees one moment while someone else writes", async () => {
    const { connection, change } = await made;
    const count = async (rows: Rows) => Number((await rows(sql`SELECT count(*) FROM lab_supplier`))[0][0]);
    const seen = await connection.moment(async ({ rows }) => {
      const before = await count(rows);
      const written = change("INSERT INTO lab_supplier VALUES (3, 'Third Example', 'x@example.org')").catch(() => "locked");
      // SQLite makes the writer wait instead, unless the file is in WAL mode.
      await Promise.race([written, Bun.sleep(100)]);
      return [before, await count(rows), await written];
    });
    expect(seen[1]).toBe(seen[0]);
    if (seen[2] !== "locked") expect(await count(statement => connection.rows(statement))).toBe(3);
  });

  test("reads any number of rows in parts, in order and without losing one", async () => {
    const { connection } = await made;
    const numbers = sql`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 990) SELECT 1000 * a.i + b.i AS c0, 'x' AS c1 FROM n a, n b WHERE a.i <= 12 ORDER BY 1`;
    for (let round = 0; round < 2; round++) {
      const parts = await connection.moment(async ({ parts }) => {
        const found: number[][] = [];
        for await (const part of parts(numbers)) found.push(part.map(([number]) => Number(number)));
        return found;
      });
      expect(parts.map(part => part.length)).toEqual([5000, 5000, 1880]);
      expect(parts.flat()).toEqual(parts.flat().toSorted((a, b) => a - b));
    }
  });

  test("really ends a statement when nobody waits for it any more", async () => {
    const { connection } = await made;
    // MySQL ends a recursive statement after 1,000 rounds, but goes through billions of rows if it has to.
    const slow = kind === "mysql" ? sql`SELECT count(*) FROM information_schema.COLLATIONS a, information_schema.COLLATIONS b, information_schema.COLLATIONS c, information_schema.COLLATIONS d`
      : sql`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 900000000) SELECT count(*) FROM n`;
    const start = performance.now();
    await expect(connection.rows(slow, AbortSignal.timeout(200))).rejects.toThrow("timed out");
    expect(performance.now() - start).toBeLessThan(2000);
    // All connections are free again at once.
    expect(await Promise.all(Array.from({ length: 10 }, () => connection.rows(sql`SELECT 1`)))).toHaveLength(10);
    await expect(connection.rows(sql`SELECT 1`, AbortSignal.abort(new Error("gone")))).rejects.toThrow("gone");
  });

  test("says what went wrong by its name and a code, and quotes nothing", async () => {
    const { connection } = await made;
    await expect(connection.rows(sql`SELECT ${name("canary")} FROM ${name("canary")}`)).rejects.toThrow(/^connect_test: the database refused, with the code \w+$/);
  });
});

test.each(["postgres", "mysql"])("a %s server that can't be reached holds nobody up", async scheme => {
  let tried = 0;
  const listen = (port: number) => Bun.listen({ hostname: "127.0.0.1", port, socket: { open() { tried++; }, data() { /* It never answers. */ } } });
  const silent = listen(0), { port } = silent;
  const open = () => connect(parseAddress(`away=${scheme}://reader@127.0.0.1:${port}/lab`));
  const waiting = open(), start = performance.now();
  await expect(waiting.rows(sql`SELECT 1`, AbortSignal.timeout(200))).rejects.toThrow("timed out");
  expect(performance.now() - start).toBeLessThan(1000);
  silent.stop(true);
  await waiting.close();

  const gone = open();
  await expect(gone.rows(sql`SELECT 1`)).rejects.toThrow("away: nothing answers there");
  // Nobody tries again for a moment, even if something listens by now.
  tried = 0;
  const back = listen(port);
  await expect(gone.rows(sql`SELECT 1`)).rejects.toThrow("away: nothing answers there");
  expect(tried).toBe(0);
  back.stop(true);
  await gone.close();
});

test("a file is sorted in memory for a question, and in temporary files for a copy of everything", async () => {
  const { connection } = await make("sqlite", "sorted", lab("sqlite")), [memory, files] = [[[2n]], [[1n]]];
  expect(await connection.rows(sql`PRAGMA temp_store`)).toEqual(memory);
  expect(await connection.moment(({ rows }) => rows(sql`PRAGMA temp_store`))).toEqual(files);
});

test("a file in WAL mode can be read while someone writes to it", async () => {
  const { connection, change } = await make("sqlite", "wal", "PRAGMA journal_mode = WAL; CREATE TABLE box (id integer PRIMARY KEY); INSERT INTO box VALUES (1)");
  const count = async () => Number((await connection.rows(sql`SELECT count(*) FROM box`))[0][0]);
  expect(await count()).toBe(1);
  await change("BEGIN IMMEDIATE; INSERT INTO box VALUES (2)");
  expect(await count()).toBe(1);
  await change("COMMIT");
  expect(await count()).toBe(2);
});

test("a file that isn't there or isn't a database is refused, and never created", async () => {
  for (const [path, message] of [["sqlite:.local/none.sqlite3", "no such file"], ["sqlite:package.json", "isn't an SQLite database"]]) {
    const connection = connect(parseAddress(path));
    await expect(connection.rows(sql`SELECT 1`)).rejects.toThrow(message);
    await connection.close();
  }
  expect(await Bun.file(".local/none.sqlite3").exists()).toBe(false);
});
