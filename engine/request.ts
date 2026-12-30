import { createHmac, timingSafeEqual } from "node:crypto";
import { LIMITS, type Op, type Page, type Request, type Within } from "../contract/explorer.ts";
import { identifier, integer, list, oneOf, optional, pattern, record, shape, text, type Check, type Shape } from "../contract/check.ts";
import { Stopped } from "./run.ts";

/** Any text will do: it is only ever compared, never interpreted. */
const words = text(0, LIMITS.text);
const factId = pattern(/^[A-Za-z0-9_-]{1,64}(\/[A-Za-z0-9_-]{1,64}){3}$/);

const direction = oneOf("in", "out");
const page: Shape = {
  limit: optional(integer(1, LIMITS.maxPage)),
  cursor: optional(pattern(/^[A-Za-z0-9._-]{1,128}$/)),
};
const place: Shape = {
  type: optional(identifier),
  origin: optional(text(1, 256)),
};
const filters: Shape = { ...place, kind: optional(oneOf("Original", "Calculated")) };

const where: Check = value => conditions(value, LIMITS.nesting) <= LIMITS.conditions;
const yes: Check = value => typeof value === "boolean";
const measure = oneOf("records", "sum", "average", "smallest", "largest");
const isGrouping = shape({
  by: oneOf("class", "record", "value"), along: optional(list(shape({ predicate: identifier, direction }), LIMITS.along)),
  predicate: optional(identifier), per: optional(oneOf("year", "month", "day")),
});
const grouping: Check = value => isGrouping(value) && record(value) && (value.by === "value") === (value.predicate !== undefined) &&
  (value.per === undefined || value.by === "value") && (value.by !== "record" || Array.isArray(value.along) && value.along.length > 0);
/** Exactly one of three. A value can be as long as one in a release. */
const key: Check = value => record(value) && Object.keys(value).length === 1 && shape({
  item: optional(identifier), value: optional(one => typeof one === "string" && one.length <= 4096), none: optional(oneOf("missing", "unreadable")),
})(value);
const isWithin = shape({ by: list(grouping, LIMITS.groupings), key: list(key), of: optional(identifier) });
const within: Check = value => isWithin(value) && (value as Within).by.length === (value as Within).key.length;

const degrees = (most: number): Check => value => Number.isFinite(value) && Math.abs(value as number) <= most;

const SHAPES: Record<Op, Shape> = {
  catalog: page,
  schema: {},
  search: { ...page, ...place, text: words, category: optional(oneOf("entity", "class", "relationship", "rule")) },
  describe: { ...page, id: identifier },
  relationshipCounts: { ...page, ...filters, id: identifier },
  expand: { ...page, ...filters, id: identifier, predicate: identifier, direction },
  explain: { id: factId },
  definitions: { ...page, id: identifier },
  path: {
    from: identifier, to: identifier, hops: integer(1, LIMITS.hops),
    kind: optional(oneOf("Original", "Calculated")),
  },
  pattern: { ...page, type: identifier, where, within: optional(within), at: optional(shape({ latitude: degrees(90), longitude: degrees(180) })) },
  totals: {
    ...page, type: identifier, where, of: optional(identifier), by: list(grouping, LIMITS.groupings), order: optional(measure), down: optional(yes),
    keep: optional(shape({ measure, test: oneOf("from", "to"), value: words })),
  },
  places: { ...page, type: optional(identifier), where: optional(where), ids: optional(value => Array.isArray(value) && value.length > 0 && list(identifier, LIMITS.maxPage)(value)) },
  changes: { ...page, id: optional(identifier) },
};

const link = shape({
  predicate: identifier, direction, type: optional(identifier), item: optional(identifier),
  count: optional(value => value === "none" || integer(1, 1_000_000)(value)), where: optional(Array.isArray),
});
const comparison = shape({
  predicate: identifier, test: oneOf("present", "absent", "is", "contains", "from", "to"), value: optional(words),
});

/** How many conditions there are, nested ones included. Infinity when any is malformed. */
function conditions(value: unknown, depth: number): number {
  if (!Array.isArray(value) || depth === 0) return Infinity;
  let count = 0;
  for (const condition of value) {
    if (!record(condition)) return Infinity;
    if ("test" in condition) {
      const compares = condition.test !== "present" && condition.test !== "absent";
      if (!comparison(condition) || compares !== (condition.value !== undefined)) return Infinity;
    } else {
      if (!link(condition)) return Infinity;
      if (condition.where !== undefined) count += conditions(condition.where, depth - 1);
    }
    count++;
  }
  return count;
}

export function valid(request: unknown): request is Request {
  return record(request) && request.v === 1 &&
    typeof request.op === "string" && Object.hasOwn(SHAPES, request.op) &&
    Object.keys(request).every(key => ["v", "op", "input", "snapshot"].includes(key)) &&
    (request.snapshot === undefined || identifier(request.snapshot)) &&
    shape(SHAPES[request.op as Op])(request.input) && (request.op !== "places" || oneSource(request.input as object));
}
/** A question or a list of records, and never something of both. */
const oneSource = (input: object) => "ids" in input ? !("type" in input) && !("where" in input) : "type" in input && "where" in input;

/** One text per question, whatever order its fields came in. */
export function canonical(value: unknown): string {
  return JSON.stringify(value, (_, member) => record(member)
    ? Object.fromEntries(Object.keys(member).sort().map(key => [key, member[key]])) : member);
}

const MINUTES = 10;
const now = () => Math.floor(Date.now() / 60_000);

/**
 * A cursor says how far to skip and when it expires, and nothing about the question. Its
 * signature ties it to one question on one data version in one scope.
 */
export class Cursors {
  constructor(private readonly secret: string, private readonly snapshot: string) {}

  private sign(question: string, offset: number, expires: number) {
    return createHmac("sha256", this.secret).update([this.snapshot, question, offset, expires].join("\n")).digest("base64url");
  }

  issue(question: string, offset: number): string {
    const expires = now() + MINUTES;
    return [offset, expires, this.sign(question, offset, expires)].join(".");
  }

  offset(question: string, { cursor }: Page): number {
    if (cursor === undefined) return 0;
    const [, offset, expires, signature] = /^([1-9]\d{0,9})\.([1-9]\d{0,9})\.([A-Za-z0-9_-]{43})$/.exec(cursor) ?? [];
    if (!signature || Number(expires) <= now()) throw new Stopped("expired");
    const expected = this.sign(question, Number(offset), Number(expires));
    if (!timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) throw new Stopped("expired");
    return Number(offset);
  }
}
