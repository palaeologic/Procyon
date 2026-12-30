/**
 * What a row says, in the forms that Explorer uses. A snapshot and the live view share all of
 * this, so a record has the same identifier, name and values in both.
 */
import { digest } from "../../engine/digest.ts";
import type { Datatype } from "../export.ts";
import type { Class } from "./mapping.ts";
import { Sql, sql, type Kind } from "./statement.ts";
import type { Column, Type } from "./structure.ts";

/** The longest text that Explorer takes, and how much of a longer one it shows. */
const LONGEST = 4096, SHOWN = 2000;

/** The database writes every value as text itself, so no number or time loses anything on the way. */
export function asText(value: Sql, { type }: Pick<Column, "type">, kind: Kind): Sql {
  const text = type === "list" ? sql`array_to_string(${value}, ', ')` : kind === "mysql" ? sql`CAST(${value} AS CHAR)` : sql`CAST(${value} AS text)`;
  return ["string", "list", "other"].includes(type) ? sql`substr(${text}, 1, ${new Sql([String(LONGEST + 1)])})` : text;
}

/** A text that is worth showing, or nothing. */
export function usable(text: unknown): string | undefined {
  if (typeof text !== "string" || !text.trim()) return undefined;
  return text.length > LONGEST ? text.slice(0, SHOWN).trimEnd() + "…" : text;
}

const NUMBER = /^-?\d+(\.\d+)?$/, DATE = /^\d{4}-\d\d-\d\d$/;
const MOMENT = /^(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d(?::\d\d)?)(?:\.(\d+))?\s*(Z|[+-]\d\d(?::?\d\d)?)?$/i;
const TIME = /^(\d\d:\d\d(?::\d\d)?)(?:\.(\d+))?\s*(Z|[+-]\d\d(?::?\d\d)?)?$/i;

/** One value the way XML Schema writes it. What doesn't fit its type stays plain text, and no value is no value. */
export function literal(written: unknown, type: Type): { value: string; datatype: Datatype } | undefined {
  const text = usable(written);
  // MySQL's way to say that there is no date.
  if (text === undefined || /^0000-00-00/.test(text)) return undefined;
  const plain = { value: text, datatype: "string" } as const;
  switch (type) {
    case "small": case "integer": case "big": return /^-?\d+$/.test(text) ? { value: text, datatype: "integer" } : plain;
    case "decimal": return NUMBER.test(text) ? { value: text, datatype: "decimal" } : plain;
    case "double": {
      const special = /^(-?)(inf(?:inity)?|nan)$/i.exec(text);
      if (special) return { value: /n$/i.test(special[2]) ? "NaN" : special[1] + "INF", datatype: "double" };
      return Number.isFinite(Number(text)) ? { value: text, datatype: "double" } : plain;
    }
    case "boolean": return /^(1|t|true)$/i.test(text) ? { value: "true", datatype: "boolean" } : /^(0|f|false)$/i.test(text) ? { value: "false", datatype: "boolean" } : plain;
    case "date": return DATE.test(text) ? { value: text, datatype: "date" } : plain;
    case "dateTime": case "instant": {
      const [, day, time, fraction, zone] = MOMENT.exec(text) ?? [];
      return day ? { value: `${day}T${clock(time, fraction, zone ?? (type === "instant" ? "Z" : ""))}`, datatype: "dateTime" } : plain;
    }
    case "time": {
      const [, time, fraction, zone] = TIME.exec(text) ?? [];
      return time ? { value: clock(time, fraction, zone ?? ""), datatype: "time" } : plain;
    }
    default: return plain;
  }
}

function clock(time: string, fraction = "", zone: string): string {
  const [part, hours, minutes = "00"] = /^([+-]\d\d):?(\d\d)?$/.exec(zone) ?? [];
  const parts = fraction.replace(/0+$/, "");
  return (time.length === 5 ? time + ":00" : time) + (parts && "." + parts) + (!part || /^.00$/.test(hours) && minutes === "00" ? zone && "Z" : `${hours}:${minutes}`);
}

/** What a record is called when nothing in its row is a name. */
export const nameless = ({ label }: Class, key: readonly string[]) => `${label} ${key.join(", ")}`;

const LETTERS = /^[A-Za-z0-9]+$/;
const MOST = 64;
/** Characters of a digest that are kept. */
export const DIGEST = 32;

/**
 * Antibody-42, or Reading-7-3 for a key of two columns. A key that can't be part of an identifier
 * is written in base64url behind a second hyphen, and one that is too long as a digest behind an
 * underscore. None of the three can be taken for another, so each record has exactly one.
 */
export function identify({ root }: Class, key: readonly string[]): string {
  const isPlain = key.length > 1 ? key.every(part => LETTERS.test(part)) : /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(key[0]);
  const id = `${root.id}-${isPlain ? key.join("-") : "-" + Buffer.from(key.length > 1 ? JSON.stringify(key) : key[0]).toString("base64url")}`;
  return id.length <= MOST ? id : `${root.id}-_${Buffer.from(digest(joined(key)).slice(0, DIGEST), "hex").toString("base64url")}`;
}

/** What an identifier points at: a broadest class with a key, or with the digest of one. */
export type Ref = { root: Class; key: string[] } | { root: Class; digest: string };

/** Undefined for anything that `identify` doesn't write. */
export function parseId(id: string, classes: ReadonlyMap<string, Class>): Ref | undefined {
  const [, type, mark, rest] = /^([A-Za-z0-9_]+)-([-_]?)(.*)$/.exec(id) ?? [];
  const root = classes.get(type);
  if (!root || root.root !== root) return undefined;
  if (mark === "_") {
    const hash = Buffer.from(rest, "base64url").toString("hex");
    return hash.length === DIGEST && Buffer.from(hash, "hex").toString("base64url") === rest ? { root, digest: hash } : undefined;
  }
  let key: unknown = [rest];
  try {
    if (mark) {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(rest, "base64url"));
      key = root.key.length > 1 ? JSON.parse(text) : [text];
    } else if (root.key.length > 1) key = rest.split("-");
  } catch { return undefined; }
  if (!Array.isArray(key) || key.length !== root.key.length || !key.every(part => typeof part === "string")) return undefined;
  // Written another way, the same key would give a second identifier for one record.
  return identify(root, key as string[]) === id ? { root, key: key as string[] } : undefined;
}

/** What the digest of a key covers. The database puts the same text together. */
export const SEPARATOR = "\u001f";
const joined = (key: readonly string[]) => key.join(SEPARATOR);
