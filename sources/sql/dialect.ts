/** What the live view asks for that every kind of database says in its own way. */
import { Unusable } from "../../server/releases.ts";
import { join, Sql, sql, type Kind } from "./statement.ts";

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
