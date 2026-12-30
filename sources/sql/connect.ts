/** Connections that can only read, whatever they are asked. The database itself makes sure of it. */
import { fileURLToPath } from "node:url";
import { SQL } from "bun";
import { Unusable } from "../../server/releases.ts";
import type { Address } from "./address.ts";
import type { FromFile, ToFile } from "./sqlite.ts";
import { render, Sql, sql, type Kind } from "./statement.ts";

export type Row = unknown[];
export type Rows = (statement: Sql) => Promise<Row[]>;
export interface Reading {
  rows: Rows;
  /**
   * The same in parts, so that memory doesn't grow with the number of rows. One at a time. The
   * statement has to say an order that leaves nothing open, and a name for each of its columns.
   */
  parts(statement: Sql): AsyncGenerator<Row[]>;
}

export interface Database {
  readonly id: string;
  readonly kind: Kind;
  /** When `signal` fires, the statement ends in the database too, and the reason is thrown. */
  rows(statement: Sql, signal?: AbortSignal): Promise<Row[]>;
  /** Everything that `work` reads is as it was at one moment, whatever is written meanwhile. */
  moment<T>(work: (reading: Reading) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** Statements at once in one database, so that it has room for its own work. */
const AT_ONCE = { postgres: 8, mysql: 8, sqlite: 4 };
/** Milliseconds for which nobody tries a server again that couldn't be reached, so that one that is away doesn't slow everything down. */
const AWAY = 5000;
/** Rows in one part. */
const PART = 5000;

/** `longest` is after how many seconds the database ends a statement by itself, if nobody has stopped it before. */
export const connect = (address: Address, longest = 120): Database => address.kind === "sqlite" ? new FileDatabase(address) : new ServerDatabase(address, longest);

class ServerDatabase implements Database {
  readonly id: string;
  readonly kind: Kind;
  private readonly sql: SQL;
  private away?: { until: number; error: Unusable };

  constructor({ id, kind, server }: Address, private readonly longest: number) {
    this.id = id;
    this.kind = kind;
    // A first argument keeps the driver from looking for an address in the environment.
    this.sql = new SQL(`${kind}://`, {
      ...server, max: AT_ONCE[kind], connectionTimeout: 3, idleTimeout: 60,
      onclose: error => {
        if (/_CONNECTION_(REFUSED|TIMEOUT|FAILED)$/.test((error as { code?: string } | null)?.code ?? "")) this.away = { until: Date.now() + AWAY, error: this.explain(error) };
      },
      ...(kind === "postgres" ? { connection: {
        default_transaction_read_only: "on", statement_timeout: longest * 1000, application_name: "Procyon", client_encoding: "UTF8",
        // Dates and times arrive in one form, and each search is planned for what it looks for.
        TimeZone: "UTC", DateStyle: "ISO, MDY", plan_cache_mode: "force_custom_plan",
      } } : {}),
    });
  }

  rows(statement: Sql, signal?: AbortSignal): Promise<Row[]> {
    if (this.away && this.away.until > Date.now()) return Promise.reject(this.away.error);
    // A PostgreSQL session is read-only from its first moment. In MySQL that takes a transaction.
    if (this.kind === "mysql") return untilLeft(this.begin("READ ONLY", rows => rows(statement), signal), signal);
    return this.run(this.sql, statement, signal);
  }

  moment<T>(work: (reading: Reading) => Promise<T>): Promise<T> {
    const isMysql = this.kind === "mysql";
    return this.begin(isMysql ? "WITH CONSISTENT SNAPSHOT, READ ONLY" : "ISOLATION LEVEL REPEATABLE READ READ ONLY", rows => work({
      rows,
      async *parts(statement) {
        if (!isMysql) await rows(sql`DECLARE parts NO SCROLL CURSOR FOR ${statement}`);
        for (let from = 0; ; from += PART) {
          const part = await rows(isMysql ? sql`${statement} LIMIT ${PART} OFFSET ${from}` : new Sql([`FETCH ${PART} FROM parts`]));
          if (part.length) yield part;
          if (part.length < PART) break;
        }
        if (!isMysql) await rows(sql`CLOSE parts`);
      },
    }));
  }

  close() {
    return this.sql.close({ timeout: 0 });
  }

  private async begin<T>(mode: string, work: (rows: Rows) => Promise<T>, signal?: AbortSignal): Promise<T> {
    let failed: unknown;
    try {
      return await this.sql.begin(mode, async transaction => {
        const stop = this.kind === "mysql" ? await this.prepare(transaction) : undefined;
        return work(statement => this.run(transaction, statement, signal, stop)).catch((error: unknown) => { failed = error; throw error; });
      }) as T;
    } catch (error) {
      throw failed ?? this.explain(error);
    }
  }

  /** MySQL takes no request to cancel. Another connection has to end the statement, by the number of this one. */
  private async prepare(transaction: SQL): Promise<() => void> {
    const [[number, version]] = await transaction.unsafe("SELECT CONNECTION_ID(), VERSION()").values() as [[number | bigint, string]];
    await transaction.unsafe(version.includes("MariaDB") ? `SET SESSION max_statement_time = ${this.longest}` : `SET SESSION max_execution_time = ${this.longest * 1000}`);
    return () => { this.sql.unsafe(`KILL QUERY ${BigInt(number)}`).catch(() => { /* It has just ended by itself. */ }); };
  }

  private async run(on: SQL, statement: Sql, signal?: AbortSignal, stop?: () => void): Promise<Row[]> {
    signal?.throwIfAborted();
    const { text, values } = render(statement, this.kind);
    const query = on.unsafe(text, values);
    const leave = stop ?? (() => { query.cancel(); });
    signal?.addEventListener("abort", leave, { once: true });
    try {
      return await query.values() as Row[];
    } catch (error) {
      signal?.throwIfAborted();
      throw this.explain(error);
    } finally {
      signal?.removeEventListener("abort", leave);
    }
  }

  /** The driver's own messages can quote an address or a value, so none of them is passed on. */
  private explain(error: unknown): Unusable {
    const { code = "", errno = "" } = error as { code?: string; errno?: string | number };
    const known = PROBLEMS.find(([pattern]) => pattern.test(`${code} ${errno}`));
    return new Unusable(`${this.id}: ${known ? known[1] : refused(errno || code)}`);
  }
}

/** Doesn't wait for a transaction that can't begin yet, because there is no connection. */
function untilLeft<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const leave = () => reject(signal!.reason as Error);
    signal?.addEventListener("abort", leave, { once: true });
    void work.then(resolve, reject).finally(() => signal?.removeEventListener("abort", leave));
  });
}

const refused = (code: string | number) => `the database refused, with the code ${code || "unknown"}`;
const PROBLEMS: [RegExp, string][] = [
  [/_CONNECTION_REFUSED|ENOTFOUND|ENOENT/, "nothing answers there. Check the host and the port, and whether the database is running"],
  [/_CONNECTION_(TIMEOUT|FAILED|CLOSED)/, "the connection failed. Check the host, and whether a firewall is in between"],
  [/ 28P01| 1045/, "the user name or the password is wrong. The password belongs in PGPASSWORD or MYSQL_PWD, or in a file that password_file names"],
  [/ 28000/, "the database doesn't let this user in from here. If it asks for encryption, use sslmode=verify-full or sslmode=require"],
  [/ 3D000| 1049/, "there is no database of this name on the server"],
  [/ 42501| 1142| 1044/, "the user may not read what is needed. Give it the right to SELECT"],
  [/ 42704/, "this PostgreSQL is too old. Procyon needs version 13 or newer"],
  [/_TLS_|AUTHENTICATION_FAILED /, "the server doesn't offer an encrypted connection. If you accept that, add sslmode=disable to the address"],
  [/CERT|VERIFY|SIGNATURE|HOSTNAME/, "the server's certificate can't be verified. If a private authority signed it, name its certificate with sslrootcert"],
  [/ 57014| 3024| 1969/, "a statement took too long and was stopped"],
];

const FILE = fileURLToPath(new URL(import.meta.url.endsWith(".ts") ? "./sqlite.ts" : "./sqlite.js", import.meta.url));
/** How long a process waits for the next question. */
const IDLE = 60_000;

/** A process that has the file open. It answers one statement at a time. */
class Reader {
  private readonly process;
  private waiting?: { resolve: (rows: Row[]) => void; reject: (error: Unusable) => void };
  ended = false;
  timer?: ReturnType<typeof setTimeout>;

  constructor(private readonly id: string) {
    // It gets no environment, also not from a .env file, because that can hold the passwords of other databases.
    this.process = Bun.spawn([process.execPath, "--no-install", "--no-env-file", FILE], {
      stdio: ["ignore", "ignore", "ignore"], env: {}, serialization: "advanced",
      ipc: (message: FromFile) => {
        if ("rows" in message) this.waiting?.resolve(message.rows);
        else this.waiting?.reject(new Unusable(`${id}: ${TROUBLE[message.code] ?? refused(message.code)}`));
      },
      onExit: () => {
        this.ended = true;
        this.waiting?.reject(new Unusable(`${this.id}: the process that reads the file has ended`));
      },
    });
    this.process.unref();
  }

  async ask(message: ToFile): Promise<Row[]> {
    if (this.ended) throw new Unusable(`${this.id}: the process that reads the file has ended`);
    // Only an open question keeps this process from ending.
    this.process.ref();
    try {
      return await new Promise((resolve, reject) => {
        this.waiting = { resolve, reject };
        this.process.send(message);
      });
    } finally {
      this.process.unref();
    }
  }

  stop() {
    this.ended = true;
    this.process.kill("SIGKILL");
    this.waiting?.reject(new Unusable(`${this.id}: the process that reads the file was stopped`));
  }
}

const TROUBLE: Record<string, string> = {
  SQLITE_CANTOPEN: "there is no such file, or it can't be opened. In WAL mode, SQLite also has to be allowed to write to the folder", SQLITE_NOTADB: "the file isn't an SQLite database",
  SQLITE_BUSY: "another program is writing to the file. Try again", SQLITE_READONLY: "the file is open for reading only",
};

class FileDatabase implements Database {
  readonly id: string;
  readonly kind = "sqlite";
  private readonly path: string;
  private readonly readers = new Set<Reader>();
  private readonly idle: Reader[] = [];
  private readonly queue: (() => void)[] = [];

  constructor({ id, path }: Address) {
    this.id = id;
    this.path = path;
  }

  rows(statement: Sql, signal?: AbortSignal): Promise<Row[]> {
    return this.with(reader => reader.ask(render(statement, "sqlite")), signal);
  }

  moment<T>(work: (reading: Reading) => Promise<T>): Promise<T> {
    return this.with(async reader => {
      const rows: Rows = statement => reader.ask(render(statement, "sqlite"));
      // An import sorts whole tables, which may not fit into memory.
      await rows(sql`PRAGMA temp_store = FILE`);
      await rows(sql`BEGIN`);
      try {
        return await work({
          rows,
          async *parts(statement) {
            await reader.ask({ ...render(statement, "sqlite"), inParts: true });
            for (let part; (part = await reader.ask({ more: PART })).length;) yield part;
          },
        });
      } finally {
        if (!reader.ended) await rows(sql`ROLLBACK`);
      }
    });
  }

  close() {
    for (const reader of this.readers) reader.stop();
    this.readers.clear();
    return Promise.resolve();
  }

  private async with<T>(work: (reader: Reader) => Promise<T>, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted();
    const reader = await this.take(signal);
    const leave = () => reader.stop();
    signal?.addEventListener("abort", leave, { once: true });
    try {
      return await work(reader);
    } catch (error) {
      signal?.throwIfAborted();
      throw error;
    } finally {
      signal?.removeEventListener("abort", leave);
      this.giveBack(reader);
    }
  }

  private async take(signal?: AbortSignal): Promise<Reader> {
    while (!this.idle.length && this.readers.size >= AT_ONCE.sqlite) {
      await new Promise<void>((resolve, reject) => {
        const turn = () => { signal?.removeEventListener("abort", leave); resolve(); };
        const leave = () => { this.queue.splice(this.queue.indexOf(turn), 1); reject(signal!.reason as Error); };
        this.queue.push(turn);
        signal?.addEventListener("abort", leave, { once: true });
      });
    }
    const known = this.idle.pop();
    if (known) {
      clearTimeout(known.timer);
      return known;
    }
    const reader = new Reader(this.id);
    this.readers.add(reader);
    try {
      await reader.ask({ open: this.path });
    } catch (error) {
      reader.stop();
      this.giveBack(reader);
      throw error;
    }
    return reader;
  }

  private giveBack(reader: Reader) {
    if (reader.ended) {
      this.readers.delete(reader);
    } else {
      this.idle.push(reader);
      reader.timer = setTimeout(() => {
        this.idle.splice(this.idle.indexOf(reader), 1);
        this.readers.delete(reader);
        reader.stop();
      }, IDLE);
      reader.timer.unref();
    }
    this.queue.shift()?.();
  }
}
