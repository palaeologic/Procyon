/** How a record appears in a statement, and what of it may be looked at. */
import type { Policy } from "../../contract/release.ts";
import { fold } from "../../engine/text.ts";
import { checkPatterns, concat, containing, digestOf, like, matches } from "./dialect.ts";
import type { Class } from "./mapping.ts";
import { at, filled, holds, match } from "./query.ts";
import { all, any, join, list, name, NOTHING, Sql, sql, type Kind } from "./statement.ts";
import type { Column, Type } from "./structure.ts";
import { asText, DIGEST, SEPARATOR, usable, type Ref } from "./values.ts";

/** A number of our own, such as a position. It isn't a value from anywhere. */
export const number = (value: number) => new Sql([String(value)]);

/** The policy file, for text that leaves and for text that is compared where it is. */
export class Guard {
  private readonly tests: RegExp[];

  constructor(private readonly policy: Policy) {
    checkPatterns(policy.prohibited.patterns);
    this.tests = policy.prohibited.patterns.map(pattern => new RegExp(pattern, "u"));
  }

  /** The text to show, or nothing when there is none or the policy prohibits it. */
  visible(text: unknown): string | undefined {
    return typeof text === "string" && this.tests.some(test => test.test(text)) ? undefined : usable(text);
  }

  /** The same question in a statement. What a reader may not see must not be found by it either. */
  shown(text: Sql, kind: Kind, type: Type = "string"): Sql {
    const isNumber = NUMERIC.includes(type);
    const patterns = this.policy.prohibited.patterns.filter(one => !isNumber || !LETTERS.test(one));
    // One look for all patterns takes half as long as one for each of two.
    return all([isNumber ? sql`${text} IS NOT NULL` : sql`trim(${text}) <> ''`, ...patterns.length ? [sql`NOT (${matches(text, patterns.map(one => `(?:${one})`).join("|"), kind)})`] : []]);
  }
}
const NUMERIC: readonly Type[] = ["small", "integer", "big", "decimal", "double", "date", "dateTime", "instant", "time"];
/** Several letters in a row, which no number, date or time has. Most policies prohibit just that, and looking for it in every number takes long. */
const LETTERS = /^\[[A-Za-z]+\]\{([4-9]|\d{2,})(,\d*)?\}$/;
/** The opposite, also where a condition is neither true nor false because a column is empty. */
export const not = (condition: Sql) => sql`NOT COALESCE(${condition}, ${NOTHING})`;
/** Several texts as one, the way that the digest of a key covers it. */
export const oneText = (parts: readonly Sql[], kind: Kind) => concat(parts.flatMap((part, i) => i ? [sql`${SEPARATOR}`, part] : [part]), kind);

/**
 * The records of a broadest class: a row of its table each, beside the rows of narrower classes
 * that belong to the same record. `alias` keeps several of them apart in one statement.
 */
export class Family {
  /** Narrower classes first, so that the first one that has a row is the class to show. */
  readonly members: Class[];
  readonly from: Sql;
  /** Position in `members`. */
  readonly type: Sql;

  constructor(readonly root: Class, private readonly classes: readonly Class[], readonly kind: Kind, readonly unicode: boolean, private readonly alias = "r") {
    const depth = (one: Class): number => one.broader ? depth(one.broader) + 1 : 0;
    this.members = classes.filter(one => one.root === root).sort((a, b) => depth(b) - depth(a));
    const narrower = this.members.slice(0, -1);
    this.from = join([sql`${root.table} AS ${name(alias)}`, ...narrower.map(one =>
      sql`LEFT JOIN ${one.table} AS ${name(this.place(one))} ON ${match(this.place(one), one.key, alias, root.key, kind)}`)], " ");
    this.type = narrower.length ? sql`CASE ${join(narrower.map((one, i) => sql`WHEN ${at(this.place(one), one.key[0])} IS NOT NULL THEN ${number(i)}`), " ")} ELSE ${number(narrower.length)} END` : number(0);
  }

  /** The same records under another name, for a condition inside a condition. */
  as = (alias: string) => new Family(this.root, this.classes, this.kind, this.unicode, alias);

  /** The name under which the statement knows the table of one of its classes. */
  place(one: Class): string {
    return one === this.root ? this.alias : `${this.alias}_${this.members.indexOf(one)}`;
  }

  /** Whether a record belongs to a class. For one that has nothing to do with these records, it never does. */
  is(one: Class): Sql {
    if (one.root !== this.root) return NOTHING;
    return one === this.root ? filled(this.alias, one.key) : sql`${at(this.place(one), one.key[0])} IS NOT NULL`;
  }

  text = (one: Class, column: Column) => asText(at(this.place(one), column), column, this.kind);

  /** A column as an index would have it, if it holds text anyway. */
  private bare = (column: Column) => column.type === "string" ? at(this.alias, column) : this.text(this.root, column);
  get name() { return this.root.name && this.bare(this.root.name); }
  get code() { return this.root.code && this.bare(this.root.code); }

  keys = () => this.root.key.map(column => this.text(this.root, column));
  /** The key as one text, so that a record can be counted once. */
  whole = () => oneText(this.keys(), this.kind);

  /** The records that some identifiers were written for. */
  has(...refs: Ref[]): Sql {
    const [keys, digests] = [refs.flatMap(ref => "key" in ref ? [ref.key] : []), refs.flatMap(ref => "digest" in ref ? [ref.digest] : [])];
    return any([
      ...keys.length ? [holds(this.alias, this.root.key, keys, this.kind)] : [],
      ...digests.length ? [sql`substr(${digestOf(this.whole(), this.kind)}, 1, ${number(DIGEST)}) IN (${list(digests)})`] : [],
    ]);
  }

  /**
   * Whether the name or the code of a record holds some text, which is folded already. Only if there
   * are `nameless` records, something has to look at the names that they get, and no index helps with that.
   */
  mentions(wanted: string, guard: Guard, nameless: boolean): Sql {
    const { name: title, code, kind, root } = this;
    const found = (text: Sql) => like(text, containing(wanted), kind, this.unicode);
    const conditions = [title, code].filter(text => text !== undefined).map(text => all([found(text), guard.shown(text, kind)]));
    if (nameless) {
      const given = concat([sql`${root.label + " "}`, ...this.keys().flatMap((part, i) => i ? [sql`${", "}`, part] : [part])], kind);
      conditions.push(all([found(given), ...title ? [not(guard.shown(title, kind))] : []]));
    }
    return any(conditions);
  }

  /** Whether some text can be in a name such as "Sample 42", which a record gets for want of one. */
  couldBeGiven(wanted: string): boolean {
    const start = fold(this.root.label) + " ";
    if (start.includes(wanted) || !this.root.key.every(({ type }) => ["small", "integer", "big"].includes(type))) return true;
    const before = /^(\D*?)-?\d[-\d, ]*$/.exec(wanted)?.[1];
    return before !== undefined && start.endsWith(before);
  }
}
