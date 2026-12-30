/**
 * One SQLite file, open for reading in a process of its own. SQLite works inside the call that
 * asks it, and nothing but the end of the process stops a statement that takes too long.
 */
import { Database } from "bun:sqlite";
import { digest } from "../../engine/digest.ts";
import { UNIT } from "../../engine/places.ts";
import { fold } from "../../engine/text.ts";
import { read, Tally, type Holds } from "../../engine/totals.ts";
import type { Value } from "./statement.ts";
import type { Type } from "./structure.ts";
import { literal } from "./values.ts";

/** `more` asks for the next rows of the statement that `text` began with `inParts`. */
export type ToFile = { open: string } | { text: string; values: Value[]; inParts?: true } | { more: number };
export type FromFile = { rows: unknown[][] } | { code: string };

const channel = process as unknown as { on(event: "message", heard: (message: ToFile) => void): void; on(event: "disconnect", heard: () => void): void; send(message: FromFile): void };
let database: Database;
let parts: Iterator<object>;

function open(path: string) {
  database = new Database(path, { readonly: true, safeIntegers: true });
  database.run("PRAGMA busy_timeout = 2000");
  // Where Procyon runs, there may be no room for a temporary file, and nothing should be copied into one.
  database.run("PRAGMA temp_store = MEMORY");
  // These treat text and numbers exactly the way Explorer does. SQLite has no such functions itself.
  const patterns = new Map<string, RegExp>();
  database.function("fold", { deterministic: true }, (text: unknown) => text === null ? null : fold(String(text)));
  database.function("digest", { deterministic: true }, (text: unknown) => text === null ? null : digest(String(text)));
  database.function("regexp", { deterministic: true }, (pattern: string, text: unknown) => {
    const known = patterns.get(pattern) ?? new RegExp(pattern, "u");
    patterns.set(pattern, known);
    return text === null ? null : known.test(String(text));
  });
  database.function("stated", { deterministic: true }, (text: unknown, type: Type) => literal(text, type)?.value ?? null);
  const numberOf = (text: unknown) => typeof text === "string" && text.trim() ? Number(text) : NaN;
  database.function("number", { deterministic: true }, (text: unknown) => Number.isFinite(numberOf(text)) ? numberOf(text) : null);
  database.function("degrees", { deterministic: true }, (text: unknown, most: bigint) => Math.abs(numberOf(text)) <= Number(most) ? BigInt(Math.round(numberOf(text) * UNIT)) : null);
  database.aggregate("numbers", {
    start: () => ({ tally: new Tally(), holds: "text" as Holds }),
    step: (all, text: string | null, holds: Holds) => { all.holds = holds; if (text !== null) all.tally.add([read(text, holds)]); },
    result: ({ tally, holds }) => {
      const { values, unreadable, sum, smallest, largest } = tally.result(holds);
      return JSON.stringify([values, unreadable, sum, smallest, largest]);
    },
  });
  // Opening alone doesn't look at the file yet.
  database.query("SELECT count(*) FROM sqlite_master").get();
}

function answer(message: ToFile): unknown[][] {
  if ("open" in message) open(message.open);
  else if ("more" in message) {
    const rows: unknown[][] = [];
    for (let next; rows.length < message.more && !(next = parts.next()).done;) rows.push(Object.values(next.value));
    return rows;
  } else if (message.inParts) parts = database.prepare<object, Value[]>(message.text).iterate(...message.values);
  else return database.query(message.text).values(...message.values);
  return [];
}

channel.on("message", message => {
  try {
    channel.send({ rows: answer(message) });
  } catch (error) {
    channel.send({ code: (error as { code?: string }).code ?? "SQLITE_ERROR" });
  }
});
channel.on("disconnect", () => process.exit());
