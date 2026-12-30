/** What the live view asks for that every kind of database says in its own way. */
import type { Holds } from "../../engine/totals.ts";
import { Unusable } from "../../server/releases.ts";
import { join, Sql, sql, type Kind } from "./statement.ts";
import type { Column, Type } from "./structure.ts";

/** Marks that NFKD splits off a letter, as in "é", and every dash that isn't a hyphen by then. */
const MARKS = "[\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff\ufe20-\ufe2f]+";
const DASHES = "\u058a\u05be\u1400\u1806\u2010\u2011\u2012\u2013\u2014\u2015\u2e17\u2e1a\u2e3a\u2e3b\u2e40\u2e5d\u301c\u3030\u30a0\u{10ead}";

/** Patterns for `like`. The text in them is folded already, as search in released data does. */
const escaped = (text: string) => text.replace(/[!%_]/g, "!$&");
export const whole = escaped;
export const starting = (text: string) => escaped(text) + "%";
export const containing = (text: string) => `%${escaped(text)}%`;

/**
 * Compares without regard to case, accents, dashes and kinds of space. In PostgreSQL an index can
 * help with the first part. The second only looks at the few texts that aren't plain ASCII.
 */
export function like(value: Sql, pattern: string, kind: Kind, unicode: boolean): Sql {
  if (kind === "sqlite") return sql`fold(${value}) LIKE ${pattern} ESCAPE '!'`;
  if (kind === "mysql") {
    // This collation takes care of case and accents.
    const text = sql`CONVERT(${value} USING utf8mb4)`, fits = (text: Sql) => sql`${text} COLLATE utf8mb4_unicode_ci LIKE ${pattern} ESCAPE '!'`;
    return sql`(${fits(text)} OR (LENGTH(${text}) > CHAR_LENGTH(${text}) AND ${fits(sql`REGEXP_REPLACE(REGEXP_REPLACE(${text}, ${"\\p{Pd}"}, '-'), ${"[\\s\\p{Z}]+"}, ' ')`)}))`;
  }
  const plain = sql`lower(${value}) LIKE ${pattern} ESCAPE '!'`;
  if (!unicode) return plain;
  const folded = sql`lower(translate(regexp_replace(regexp_replace(normalize(${value}, NFKD), ${MARKS}, '', 'g'), ${"\\s+"}, ' ', 'g'), ${DASHES}, ${"-".repeat([...DASHES].length)}))`;
  return sql`(${plain} OR (octet_length(${value}) > char_length(${value}) AND ${folded} LIKE ${pattern} ESCAPE '!'))`;
}

/** An order that is the same in every database, and in `byCharacter`. */
export const inOrder = (value: Sql, kind: Kind) =>
  kind === "postgres" ? sql`${value} COLLATE "C"` : kind === "mysql" ? sql`CONVERT(${value} USING utf8mb4) COLLATE utf8mb4_bin` : sql`${value} COLLATE BINARY`;
export const byCharacter = (a: string, b: string) => a === b ? 0 : Buffer.compare(Buffer.from(a), Buffer.from(b));

export const concat = (parts: readonly Sql[], kind: Kind) => kind === "mysql" ? sql`CONCAT(${join(parts, ", ")})` : sql`(${join(parts, " || ")})`;

/** SHA-256 in hexadecimal. */
export const digestOf = (value: Sql, kind: Kind) =>
  kind === "postgres" ? sql`encode(sha256(convert_to(${value}, 'UTF8')), 'hex')` : kind === "mysql" ? sql`SHA2(CONVERT(${value} USING utf8mb4), 256)` : sql`digest(${value})`;

/** Whether a text contains what a regular expression describes, upper and lower case apart. */
export const matches = (value: Sql, expression: string, kind: Kind) =>
  kind === "postgres" ? sql`${value} ~ ${expression}` : kind === "mysql" ? sql`${inOrder(value, kind)} REGEXP ${expression}` : sql`${value} REGEXP ${expression}`;

const NATIVE: readonly Type[] = ["small", "integer", "big", "decimal"];
/** The same as `literal` gives for the text of a value, so that a group has the name that a record shows. */
export function stated(text: Sql, type: Type, kind: Kind): Sql {
  if (["string", "uuid", "list", "other"].includes(type)) return sql`CASE WHEN ${kind === "mysql" ? sql`CHAR_LENGTH` : sql`length`}(${text}) > 4096 THEN ${concat([sql`rtrim(substr(${text}, 1, 2000))`, sql`'…'`], kind)} ELSE ${text} END`;
  if (NATIVE.includes(type) || type === "date") return text;
  if (kind === "sqlite") return sql`stated(${text}, ${new Sql([`'${type}'`])})`;
  if (type === "boolean") return kind === "postgres" ? text : sql`CASE ${text} WHEN '1' THEN 'true' WHEN '0' THEN 'false' ELSE ${text} END`;
  if (type === "double") return sql`CASE ${text} WHEN 'Infinity' THEN 'INF' WHEN '-Infinity' THEN '-INF' ELSE ${text} END`;
  if (type === "time") return kind === "mysql" ? text : sql`regexp_replace(regexp_replace(${text}, '[+]00$', 'Z'), '([+-][0-9]{2})$', '\\1:00')`;
  // PostgreSQL leaves out zeros at the end of a second itself.
  const moment = sql`replace(${kind === "postgres" ? text : sql`CASE WHEN LOCATE('.', ${text}) > 0 THEN TRIM(TRAILING '.' FROM TRIM(TRAILING '0' FROM ${text})) ELSE ${text} END`}, ' ', 'T')`;
  return type === "dateTime" ? moment : kind === "postgres" ? sql`replace(${moment}, '+00', 'Z')` : concat([moment, sql`'Z'`], kind);
}

/** Whether a text begins like 2026-12-30. */
export const isDated = (text: Sql, kind: Kind) => kind === "sqlite" ? sql`${text} GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'` : matches(text, "^[0-9]{4}-[0-9]{2}-[0-9]{2}", kind);

const NUMBER = "^\\s*[-+]?([0-9]+[.]?[0-9]*|[.][0-9]+)([eE][-+]?([0-9]{1,2}|[0-2][0-9]{2}))?\\s*$";
/** A value to add up, or nothing if it can't be read. PostgreSQL and MySQL add decimal numbers exactly. SQLite gets the text, because its own numbers aren't exact. */
export function reading(value: Sql, { type }: Column, text: Sql, holds: Holds, kind: Kind): Sql {
  if (kind === "sqlite") return text;
  if (holds === "dates") return sql`CASE WHEN ${isDated(text, kind)} THEN ${inOrder(text, kind)} END`;
  const exact = kind === "postgres" ? sql`numeric` : sql`DECIMAL(65, 30)`;
  if (NATIVE.includes(type)) return type === "decimal" && kind === "postgres" ? sql`NULLIF(CAST(${value} AS numeric), 'NaN')` : sql`CAST(${value} AS ${exact})`;
  return numberIn(text, kind);
}

/** Of some readings: how many there are, how many can't be read, their sum, the smallest and the largest, as a list in JSON. `said` is 1 where a record states anything. */
export function numbers(reading: Sql, said: Sql, holds: Holds, kind: Kind): Sql {
  if (kind === "sqlite") return sql`numbers(${reading}, ${new Sql([`'${holds}'`])})`;
  const text = (one: Sql) => kind === "postgres" ? sql`CAST(${one} AS text)` : sql`CAST(${one} AS CHAR)`;
  const all = [sql`count(${reading})`, sql`sum(${said}) - count(${reading})`, holds === "dates" ? sql`NULL` : sql`sum(${reading})`, sql`min(${reading})`, sql`max(${reading})`].map(text);
  return kind === "postgres" ? sql`CAST(json_build_array(${join(all, ", ")}) AS text)` : text(sql`JSON_ARRAY(${join(all, ", ")})`);
}

/** The number that a text is, or nothing. */
export const numberIn = (text: Sql, kind: Kind) => kind === "sqlite" ? sql`number(${text})` : sql`CASE WHEN ${matches(text, NUMBER, kind)} THEN CAST(${text} AS ${kind === "postgres" ? sql`numeric` : sql`DECIMAL(65, 30)`}) END`;

/** Degrees as whole numbers of 0.00001, or nothing if the text is no number up to `most`. */
export function degrees(text: Sql, most: 90 | 180, kind: Kind): Sql {
  const limit = new Sql([String(most)]);
  if (kind === "sqlite") return sql`degrees(${text}, ${limit})`;
  const number = sql`CASE WHEN ${matches(text, NUMBER, kind)} THEN CAST(${text} AS ${kind === "postgres" ? sql`double precision` : sql`DOUBLE`}) END`;
  return sql`CASE WHEN abs(${number}) <= ${limit} THEN CAST(floor(${number} * 100000 + 0.5) AS ${kind === "postgres" ? sql`integer` : sql`SIGNED`}) END`;
}

/** Escapes with a letter, look-around, and character classes by name mean different things in different places. */
const STRANGE = /\\[^\W_dDsSwW]|\\[DSW](?=[^[]*\])|\(\?(?!:)|\[[^\]]*\[[:.=]/;

/**
 * Every database has regular expressions of its own. Only what means the same in all of them is
 * used, because one that means something else would show what the policy prohibits.
 */
export function checkPatterns(patterns: readonly string[]) {
  const isLarge = (pattern: string) => [...pattern.matchAll(/\{(\d+)(?:,(\d*))?\}/g)].some(([, from, to]) => Math.max(Number(from), Number(to ?? 0)) > 255);
  const strange = patterns.findIndex(pattern => STRANGE.test(pattern) || isLarge(pattern));
  if (strange >= 0) throw new Unusable(`Pattern ${strange + 1} of the policy uses something that not every database understands. For live sources, use letters, [classes], groups, | and {counts} up to 255`);
}
