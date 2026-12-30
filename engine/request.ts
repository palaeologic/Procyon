import { createHmac, timingSafeEqual } from "node:crypto";
import type { Op, Page, Reply, RequestV1, Status } from "../contract.ts";
import { canonical, identifier, type Scope } from "./scope.ts";

type Field = (value: unknown) => boolean;
const optional = (valid: Field): Field => value => value === undefined || valid(value);
const number = (min: number, max: number): Field => value =>
  typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
const direction: Field = value => value === "in" || value === "out";
const page = {
  limit: optional(number(1, 500)),
  cursor: optional(value => typeof value === "string" && /^[A-Za-z0-9._-]{1,128}$/.test(value)),
};
const filters = {
  type: optional(identifier),
  origin: optional(value => typeof value === "string" && value.length > 0 && value.length <= 2048),
};
const templates: Record<Op, Record<string, Field>> = {
  catalog: page,
  search: {
    ...page, ...filters,
    text: value => typeof value === "string" && /^[\p{L}\p{M}\p{N} ()'._–-]{0,96}$/u.test(value),
    category: optional(value => value === "class" || value === "relationship" ||
      value === "entity" || value === "rule"),
  },
  describe: { ...page, id: identifier },
  definitions: { ...page, id: identifier },
  relationshipCounts: { ...page, ...filters, id: identifier },
  expand: { ...page, ...filters, id: identifier, predicate: identifier, direction },
  explain: { id: identifier },
  path: { from: identifier, to: identifier, depth: number(1, 4) },
  pattern: {
    ...page, type: identifier, predicate: identifier, direction, min: number(1, 1_000_000),
    targetType: optional(identifier),
  },
};
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;
}
export function valid(request: unknown): request is RequestV1 {
  if (!record(request) || request.v !== 1 || typeof request.op !== "string" ||
      !Object.hasOwn(templates, request.op) ||
      !Object.keys(request).every(key => ["v", "op", "input", "snapshot"].includes(key)) ||
      !(request.snapshot === undefined || identifier(request.snapshot))) return false;
  const { input } = request;
  const fields = templates[request.op as Op];
  return record(input) && Object.keys(input).every(key => Object.hasOwn(fields, key)) &&
    Object.entries(fields).every(([key, check]) => check(input[key]));
}

const MAX_BYTES = 2 * 1024 * 1024;
const fits = (value: unknown) => Buffer.byteLength(JSON.stringify(value)) <= MAX_BYTES;
const minute = () => Math.floor(Date.now() / 60_000);

export function status(scope: Scope): Status {
  const { graphs, snapshot } = scope;
  return { v: 1, graphs, snapshot, stale: graphs.some(g => Date.parse(g.staleAt) <= Date.now()),
    returned: 0, complete: false, truncated: false };
}

export class Incomplete extends Error {
  constructor(readonly reason: NonNullable<Status["reason"]>) { super(reason); }
}

/** The cursor contains no IDs or queries. The MAC binds it to this exact operation and scope. */
export function pager(scope: Scope, request: RequestV1) {
  const { cursor, ...input } = request.input as Page;
  const limit = input.limit ?? 25;
  const sign = (offset: number, expires: number) => createHmac("sha256", scope.cursorSecret)
    .update(canonical([scope.snapshot, request.v, request.op, input, offset, expires])).digest("base64url");
  let offset = 0;
  if (cursor) {
    const parts = /^([1-9]\d{0,9})\.([1-9]\d{0,9})\.([A-Za-z0-9_-]{43})$/.exec(cursor);
    if (!parts || Number(parts[2]) <= minute() ||
        !timingSafeEqual(Buffer.from(parts[3]), Buffer.from(sign(Number(parts[1]), Number(parts[2]))))) {
      throw new Incomplete("expired");
    }
    offset = Number(parts[1]);
  }
  return function slice<T>(rows: T[], output: (rows: T[]) => Reply<Op>["data"],
                           weight: (row: T) => number = () => 1): Reply<Op> {
    let count = 0;
    let cost = 0;
    while (count < limit && offset + count < rows.length) {
      cost += weight(rows[offset + count]);
      if (cost > 500) break;
      count++;
    }
    if (count === 0 && offset < rows.length) throw new Incomplete("budget");
    const expires = minute() + 10;
    let reduced = false;
    while (true) {
      const end = offset + count;
      const more = end < rows.length;
      const reply: Reply<Op> = {
        ...status(scope), returned: count, total: rows.length, complete: !more, truncated: more,
        ...(more ? { reason: reduced ? "bytes" : "page", next: end + "." + expires + "." + sign(end, expires) } : {}),
        data: output(rows.slice(offset, end)),
      };
      if (fits(reply)) return reply;
      if (count <= 1) throw new Incomplete("bytes");
      reduced = true;
      count = Math.floor(count / 2);
    }
  };
}
