/**
 * One SQLite file, open for reading in a process of its own. SQLite works inside the call that
 * asks it, and nothing but the end of the process stops a statement that takes too long.
 */
import { Database } from "bun:sqlite";
import { digest } from "../../engine/digest.ts";
import { fold } from "../../engine/text.ts";
import type { Value } from "./statement.ts";

export type ToFile = { open: string } | { text: string; values: Value[] };
export type FromFile = { rows: unknown[][] } | { code: string };

const channel = process as unknown as { on(event: "message", heard: (message: ToFile) => void): void; on(event: "disconnect", heard: () => void): void; send(message: FromFile): void };
let database: Database;

function open(path: string) {
  database = new Database(path, { readonly: true, safeIntegers: true });
  database.run("PRAGMA busy_timeout = 2000");
  // The first two compare text exactly the way Explorer does. SQLite has no such functions itself.
  const patterns = new Map<string, RegExp>();
  database.function("fold", { deterministic: true }, (text: unknown) => text === null ? null : fold(String(text)));
  database.function("digest", { deterministic: true }, (text: unknown) => text === null ? null : digest(String(text)));
  database.function("regexp", { deterministic: true }, (pattern: string, text: unknown) => {
    const known = patterns.get(pattern) ?? new RegExp(pattern, "u");
    patterns.set(pattern, known);
    return text === null ? null : known.test(String(text));
  });
  // Opening alone doesn't look at the file yet.
  database.query("SELECT count(*) FROM sqlite_master").get();
}

channel.on("message", message => {
  try {
    if ("open" in message) open(message.open);
    channel.send({ rows: "open" in message ? [] : database.query(message.text).values(...message.values) });
  } catch (error) {
    channel.send({ code: (error as { code?: string }).code ?? "SQLITE_ERROR" });
  }
});
channel.on("disconnect", () => process.exit());
