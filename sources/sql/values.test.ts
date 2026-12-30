import { describe, expect, test } from "bun:test";
import { identifier } from "../../contract/check.ts";
import type { Class } from "./mapping.ts";
import { valueFor } from "./query.ts";
import type { Column, Type } from "./structure.ts";
import { identify, literal, parseId, usable } from "./values.ts";

test("values are written the way XML Schema does, and what doesn't fit its type stays text", () => {
  const cases: [Type, string | null, string | undefined, string?][] = [
    ["big", "42", "42", "integer"], ["integer", "4.2", "4.2", "string"], ["decimal", "12.50", "12.50", "decimal"], ["decimal", "NaN", "NaN", "string"],
    ["double", "1e+20", "1e+20", "double"], ["double", "-Infinity", "-INF", "double"], ["double", "NaN", "NaN", "double"], ["double", "much", "much", "string"],
    ["boolean", "1", "true", "boolean"], ["boolean", "false", "false", "boolean"], ["boolean", "2", "2", "string"],
    ["date", "2026-12-30", "2026-12-30", "date"], ["date", "infinity", "infinity", "string"], ["date", "0000-00-00", undefined],
    ["instant", "2026-12-30 08:00:00.120000+00", "2026-12-30T08:00:00.12Z", "dateTime"], ["instant", "2026-12-30 08:00:00", "2026-12-30T08:00:00Z", "dateTime"],
    ["dateTime", "2026-12-30 08:00:00.000000", "2026-12-30T08:00:00", "dateTime"], ["dateTime", "2026-12-30T08:00+0530", "2026-12-30T08:00:00+05:30", "dateTime"], ["dateTime", "yesterday", "yesterday", "string"],
    ["time", "09:30:00+00", "09:30:00Z", "time"], ["time", "120:30:00", "120:30:00", "string"], ["string", "  ", undefined], ["string", "", undefined], ["string", null, undefined],
  ];
  for (const [type, written, value, datatype] of cases) expect(literal(written, type)).toEqual(value === undefined ? undefined : { value, datatype } as never);
});

test("a very long text is shortened where one can see it", () => {
  expect(usable("x".repeat(4096))).toHaveLength(4096);
  expect(usable("x ".repeat(2100))).toBe("x ".repeat(1000).trimEnd() + "…");
});

describe("a record's identifier", () => {
  const classOf = (id: string, key: number) => {
    const one = { id, key: Array(key).fill({ name: "k", type: "string", nullable: false }) } as Class;
    one.root = one;
    return one;
  };
  const [one, pair, long] = [classOf("Strain", 1), classOf("Well_plate", 2), classOf("X".repeat(40), 1)];
  const classes = new Map([one, pair, long].map(type => [type.id, type]));

  test("is short, readable where it can be, and leads back to the key", () => {
    expect(identify(one, ["42"])).toBe("Strain-42");
    expect(identify(one, ["a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11"])).toBe("Strain-a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11");
    expect(identify(pair, ["7", "A3"])).toBe("Well_plate-7-A3");
    for (const type of [one, pair, long]) {
      const seen = new Set<string>();
      for (const text of ["42", "-42", "_x", "--", "a b", "C57BL/6", "Größe", "a-b", "2026-12-30", "", "\u0000", "日本", "1.5", "x".repeat(20), "[\"a\"]"]) {
        const key = type === pair ? [text, "1"] : [text];
        const id = identify(type, key);
        expect(identifier(id)).toBe(true);
        expect(seen.has(id)).toBe(false);
        seen.add(id);
        const parsed = parseId(id, classes)!;
        expect(parsed.root).toBe(type);
        if ("key" in parsed) expect(parsed.key).toEqual(key);
      }
    }
  });

  test("has a digest in place of a key that is too long", () => {
    const id = identify(long, ["http://purl.example.org/terms/with/a/long/address#EX_0000084"]);
    expect(id).toHaveLength(64);
    expect(parseId(id, classes)).toEqual({ root: long, digest: expect.stringMatching(/^[0-9a-f]{32}$/) });
  });

  test("that nobody was given is no identifier", () => {
    const again = Buffer.from("42").toString("base64url");
    for (const id of ["Strain", "Strain-", "strain-42", `Strain--${again}`, "Strain--!!", "Strain-_abc", "Well_plate-7", "Well_plate-7-3-1", "Well_plate--NDI", "Other-1", "", "Strain-a b"]) expect(parseId(id, classes)).toBeUndefined();
  });
});

test("a text only becomes a value for a column that can hold it", () => {
  const value = (type: Type, text: string) => valueFor({ name: "x", type, nullable: false } satisfies Column, text, "postgres");
  for (const [type, good, bad] of [
    ["small", ["-32768", "7"], ["32768", "x", "1.0", ""]], ["integer", ["2147483647"], ["2147483648"]], ["big", ["9223372036854775807"], ["9223372036854775808", "99999999999999999999"]],
    ["date", ["2028-02-29"], ["2026-02-29", "2026-13-01", "today", "2026-1-1"]], ["instant", ["2026-12-30 08:00:00.12+00"], ["now", "2026-12-30 08:00:00 or so"]],
    ["uuid", ["a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11"], ["a0eebc99"]], ["decimal", ["-1.50"], ["1e5", "NaN"]], ["boolean", ["true"], ["yes"]], ["string", ["'; --"], ["\0"]],
  ] as [Type, string[], string[]][]) {
    for (const text of good) expect(value(type, text)).toBe(text);
    for (const text of bad) expect(value(type, text)).toBeUndefined();
  }
});
