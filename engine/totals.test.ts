import { describe, expect, test } from "bun:test";
import { LIMITS, type GroupKey, type Grouping, type Inputs, type Op, type Reply, type Within } from "../contract/explorer.ts";
import { Engine } from "./index.ts";
import { build, open, type Draft } from "./fixture.ts";

const relation = (label: string) => ({ label, category: "relationship" as const });
const kind = (label: string) => ({ label, category: "class" as const });

/** Samples from sites in countries. The partner's graph adds a site, a sample and more about sample 1. */
function lab(change: (drafts: Draft[]) => void = () => {}) {
  const drafts: Draft[] = [
    { id: "terms", role: "ontology",
      items: {
        Thing: kind("Thing"), Sample: kind("Sample"), Frozen: kind("Frozen sample"), Site: kind("Site"), Country: kind("Country"),
        rdf_type: relation("Type"), rdfs_subClassOf: relation("Kind of"), taken: relation("Taken at"), lies: relation("Lies in"),
        volume: relation("Volume"), takenOn: relation("Taken on"), status: relation("Status"), dilution: relation("Dilution"), height: relation("Height"),
      },
      facts: [["Sample", "rdfs_subClassOf", "Thing"], ["Frozen", "rdfs_subClassOf", "Sample"]] },
    { id: "a", role: "records", requires: ["terms"], entry: { audience: "open" },
      items: {
        ...Object.fromEntries([1, 2, 3, 4, 5].map(i => ["s" + i, { label: "Sample " + i, type: i > 3 ? "Frozen" : "Sample" }])),
        basel: { label: "Basel", type: "Site" }, porto: { label: "Porto", type: "Site" }, tent: { label: "Tent", type: "Site" },
        ch: { label: "Switzerland", type: "Country" }, pt: { label: "Portugal", type: "Country" },
      },
      facts: [
        ["s1", "taken", "basel"], ["s2", "taken", "basel"], ["s2", "taken", "porto"], ["s3", "taken", "porto"], ["s4", "taken", "tent"],
        ["basel", "lies", "ch"], ["porto", "lies", "pt"],
      ],
      values: [
        ["s1", "volume", "0.1", "decimal"], ["s2", "volume", "0.2", "decimal"], ["s3", "volume", "-1.25", "decimal"], ["s5", "volume", "1.50E1", "double"],
        ["s1", "takenOn", "2026-11-30", "date"], ["s2", "takenOn", "2026-12-01", "date"], ["s3", "takenOn", "2026-12-31T23:30:00-05:00", "dateTime"], ["s4", "takenOn", "last week"],
        ["s1", "dilution", "100"], ["s2", "dilution", "neat"], ["s3", "dilution", "9"], ["s4", "dilution", ""],
        ["basel", "height", "260", "integer"], ["porto", "height", "80", "integer"], ["tent", "height", "80", "integer"],
      ] },
    { id: "b", role: "records", requires: ["terms"], entry: { audience: "partner" },
      items: {
        s1: { label: "Sample 1", type: "Sample" }, s6: { label: "Sample 6", type: "Sample" }, oslo: { label: "Oslo", type: "Site" },
        basel: { label: "Basel", type: "Site" },
      },
      facts: [["s6", "taken", "oslo"], ["s1", "taken", "oslo"], ["basel", "lies", "oslo"]],
      values: [["s6", "volume", "1000", "decimal"], ["s1", "volume", "0.10", "decimal"], ["s6", "status", "Hidden status"], ["s1", "status", "Hidden status"], ["s6", "takenOn", "1999-01-01", "date"]] },
  ];
  change(drafts);
  return build(drafts);
}
const OPEN = ["terms", "a"], ALL = [...OPEN, "b"];
const reader = (granted = OPEN, fixture = lab()) => new Engine(open(fixture, granted), "secret");
const engine = reader();

function ask<K extends Op>(op: K, input: Inputs[K], on = engine): Reply<K> {
  return on.answer({ v: 1, op, input }) as Reply<K>;
}
type Input = Partial<Inputs["totals"]>;
const count = (input: Input = {}, on = engine) => ask("totals", { type: "Sample", where: [], by: [], ...input }, on);
const data = (input: Input = {}, on = engine) => count(input, on).data!;
const name = (key: GroupKey) => "item" in key ? key.item.id : "value" in key ? key.value : key.none;
/** Each group as its names and one of its numbers. */
const rows = (input: Input, measure: "records" | "sum" | "average" | "smallest" | "largest" = "records", on = engine) =>
  data(input, on).rows.map(({ key, totals }) => [...key.map(name), totals[measure]]);

const site: Grouping = { by: "record", along: [{ predicate: "taken", direction: "out" }] };
const country: Grouping = { by: "record", along: [...site.along, { predicate: "lies", direction: "out" }] };
const height: Grouping = { by: "value", along: site.along, predicate: "height" };
const month: Grouping = { by: "value", predicate: "takenOn", per: "month" };

describe("numbers about all records", () => {
  test("add decimals without rounding, and count what they leave out", () => {
    const { whole, holds, rows, groups } = data({ of: "volume" });
    expect(whole).toEqual({ records: 5, values: 4, missing: 1, unreadable: 0, sum: "14.05", average: "3.5125", smallest: "-1.25", largest: "15" });
    expect({ holds, rows, groups }).toEqual({ holds: "numbers", rows: [], groups: 0 });
    expect(data({ of: "volume", where: [{ predicate: "volume", test: "to", value: "0.2" }, { predicate: "volume", test: "from", value: "0" }] }).whole)
      .toMatchObject({ records: 2, sum: "0.3", average: "0.15" });
    expect(data().whole).toEqual({ records: 5 });
  });

  test("never take a missing value or a word for zero", () => {
    // Text that holds numbers now and then: one says "neat", one is empty, and sample 5 has none.
    expect(data({ of: "dilution" }).whole).toEqual({ records: 5, values: 2, missing: 1, unreadable: 2, sum: "109", average: "54.5", smallest: "9", largest: "100" });
    expect(data({ of: "status" }).whole).toEqual({ records: 5, values: 0, missing: 5, unreadable: 0 });
  });

  test("are a first and a last day for dates, and no sum", () => {
    expect(data({ of: "takenOn" })).toMatchObject({ holds: "dates", whole: { records: 5, values: 3, missing: 1, unreadable: 1, smallest: "2026-11-30", largest: "2026-12-31T23:30:00-05:00" } });
    expect(data({ of: "takenOn" }).whole).not.toHaveProperty("sum");
  });

  test("stay exact when they are huge, tiny or many", () => {
    const sum = (values: string[]) => {
      const on = reader(OPEN, lab(drafts => {
        const [, a] = drafts;
        values.forEach((value, i) => { a.items!["x" + i] = { label: "X" + i, type: "Country" }; a.values!.push(["x" + i, "volume", value, "decimal"]); });
      }));
      return data({ type: "Country", of: "volume" }, on).whole;
    };
    expect(sum(["9007199254740993", "9007199254740993"]).sum).toBe("18014398509481986");
    expect(sum(["1e21", "0.000000000000000000001"]).sum).toBe("1000000000000000000000.000000000000000000001");
    expect(sum(["-0.5", ".5", "+1.", "1e-7"])).toMatchObject({ sum: "1.0000001", smallest: "-0.5", largest: "1" });
    expect(sum(["2", "2", "3"]).average).toBe("2.33333333333");
    expect(sum(Array(1000).fill("0.1")).sum).toBe("100");
    expect(sum(["NaN", "INF", "0x10", "1,5", "1e999", "--1", "."])).toMatchObject({ values: 0, unreadable: 7 });
  });
});

describe("groups", () => {
  test("follow links, count a record in each group it belongs to, and say how many do", () => {
    expect(rows({ by: [site] })).toEqual([["basel", 2], ["porto", 2], ["tent", 1], ["missing", 1]]);
    expect(data({ by: [site] })).toMatchObject({ groups: 4, repeated: 1, whole: { records: 5 } });
    expect(rows({ by: [country], of: "volume" }, "sum")).toEqual([["pt", "-1.05"], ["ch", "0.3"], ["missing", "15"]]);
    expect(data({ by: [month] }).repeated).toBe(0);
  });

  test("are classes, values, or dates by year, month and day as they were written", () => {
    expect(rows({ by: [{ by: "class" }] })).toEqual([["Frozen", 2], ["Sample", 3]]);
    expect(rows({ by: [{ by: "class", along: site.along }] })).toEqual([["Site", 4], ["missing", 1]]);
    expect(rows({ by: [height] })).toEqual([["80", 3], ["260", 2], ["missing", 1]]);
    expect(rows({ by: [month] })).toEqual([["2026-11", 1], ["2026-12", 2], ["missing", 1], ["unreadable", 1]]);
    expect(rows({ by: [{ ...month, per: "year" }] })[0]).toEqual(["2026", 3]);
    expect(rows({ by: [{ ...month, per: "day" }] })[2]).toEqual(["2026-12-31", 1]);
  });

  test("of classes agree with search and with questions when a record has several", () => {
    // Rules find that samples 1 and 4 are rare, that sample 1 is frozen, and that Basel is a harbour.
    const found = [["basel", "rdf_type", "Harbour"], ["s1", "rdf_type", "Frozen"], ["s1", "rdf_type", "Rare"], ["s4", "rdf_type", "Rare"]] as [string, string, string][];
    const sorted = reader([...OPEN, "found"], lab(drafts => {
      Object.assign(drafts[0].items!, { Rare: kind("Rare thing"), Harbour: kind("Harbour"), own: { label: "Own rule", category: "rule" } });
      drafts[0].facts!.push(["Rare", "rdfs_subClassOf", "Thing"]);
      drafts.push({ id: "found", role: "conclusions", requires: ["a", "terms"], entry: { audience: "open" }, facts: found, proofs: found.map(() => ["own", [], []]) });
    }));
    const byClass: Grouping = { by: "class" };
    expect(rows({ by: [byClass] }, "records", sorted)).toEqual([["Frozen", 3], ["Rare", 2], ["Sample", 2]]);
    expect(data({ by: [byClass] }, sorted)).toMatchObject({ whole: { records: 5 }, groups: 3, repeated: 2 });
    expect(rows({ by: [{ ...byClass, along: site.along }] }, "records", sorted)).toEqual([["Harbour", 2], ["Site", 4], ["missing", 1]]);

    const counts = new Map(ask("search", { text: "" }, sorted).data!.types.map(({ item, count }) => [item.id, count]));
    for (const { key, totals } of data({ type: "Thing", by: [byClass] }, sorted).rows) expect(counts.get(name(key[0]))).toBe(totals.records);
    for (const { item, records } of ask("schema", {}, sorted).data!.classes) {
      expect(data({ type: item.id }, sorted).whole.records).toBe(records);
      expect(ask("pattern", { type: item.id, where: [] }, sorted).total).toBe(records);
    }
    const rare = ask("pattern", { type: "Sample", where: [], within: { by: [byClass], key: [{ item: "Rare" }] } }, sorted).data!;
    expect(rare.matches.map(({ item }) => item.id)).toEqual(["s1", "s4"]);
  });

  test("pair a site only with its own country", () => {
    expect(rows({ by: [site, country] })).toEqual([["basel", "ch", 2], ["porto", "pt", 2], ["tent", "missing", 1], ["missing", "missing", 1]]);
    expect(rows({ by: [height, country] })).toEqual([["80", "pt", 2], ["80", "missing", 1], ["260", "ch", 2], ["missing", "missing", 1]]);
    // Two things that hang together in no way are paired in every way.
    expect(rows({ by: [site, { by: "value", predicate: "dilution" }], where: [{ predicate: "dilution", test: "is", value: "neat" }] }))
      .toEqual([["basel", "neat", 1], ["porto", "neat", 1]]);
  });

  test("come by name or by a number, either way up, with nothing recorded last by name", () => {
    expect(rows({ by: [site], down: true }).map(([id]) => id)).toEqual(["tent", "porto", "basel", "missing"]);
    expect(rows({ by: [site], of: "volume", order: "sum" }, "sum")).toEqual([["porto", "-1.05"], ["basel", "0.3"], ["missing", "15"], ["tent", undefined]]);
    expect(rows({ by: [site], of: "volume", order: "sum", down: true }, "sum")).toEqual([["missing", "15"], ["basel", "0.3"], ["porto", "-1.05"], ["tent", undefined]]);
    expect(rows({ by: [site], of: "takenOn", order: "largest", down: true }, "largest").map(([id]) => id)).toEqual(["porto", "basel", "tent", "missing"]);
    expect(rows({ by: [{ by: "value", predicate: "dilution" }] }).map(([value]) => value)).toEqual(["9", "100", "", "neat", "missing"]);
  });

  test("can be left out by one of their numbers, and the reply says how many there were", () => {
    const keep = (measure: "records" | "sum" | "largest", test: "from" | "to", value: string, of?: string) => {
      const reply = count({ by: [site], keep: { measure, test, value }, of });
      return [reply.total, reply.data!.groups, reply.data!.whole.records, ...reply.data!.rows.map(({ key }) => name(key[0]))];
    };
    expect(keep("records", "from", "2")).toEqual([2, 4, 5, "basel", "porto"]);
    expect(keep("sum", "to", "0.3", "volume")).toEqual([2, 4, 5, "basel", "porto"]);
    // A group without a sum is neither above nor below one.
    expect(keep("sum", "from", "-1000", "volume")).toEqual([3, 4, 5, "basel", "porto", "missing"]);
    expect(keep("largest", "from", "2026-12-31", "takenOn")).toEqual([1, 4, 5, "porto"]);
  });

  test("come in pages with exact totals", () => {
    const first = count({ by: [site], limit: 3 });
    expect(first).toMatchObject({ returned: 3, total: 4, complete: false, truncated: true, reason: "page" });
    const rest = count({ by: [site], limit: 3, cursor: first.next });
    expect(rest).toMatchObject({ returned: 1, total: 4, complete: true, data: { whole: { records: 5 }, groups: 4, repeated: 1 } });
    expect(count({ by: [country], limit: 3, cursor: first.next }).reason).toBe("expired");
  });

  test("stop at their limit instead of leaving some out", () => {
    // One country with many values for two attributes belongs to every pair of them.
    const pairs = (n: number) => count({ type: "Country", by: ["status", "dilution"].map(predicate => ({ by: "value", predicate })), limit: 1 }, reader(OPEN, lab(([, a]) => {
      for (let i = 0; i < 200; i++) a.values!.push(["ch", "status", "s" + i]);
      for (let i = 0; i < n; i++) a.values!.push(["ch", "dilution", "d" + i]);
    })));
    // The other country has neither, which is a group too.
    expect(pairs(LIMITS.groups / 200 - 1)).toMatchObject({ total: LIMITS.groups - 199, data: { repeated: 1 } });
    const reply = pairs(LIMITS.groups / 200);
    expect(reply).toMatchObject({ reason: "budget", truncated: true, complete: false });
    expect(reply.data).toBeUndefined();
  });
});

describe("every number can be checked", () => {
  const behind = (within: Within, input: Input = {}, on = engine) => ask("pattern", { type: "Sample", where: [], ...input, within } as Inputs["pattern"], on);
  const asked = (key: GroupKey[]): Within["key"] => key.map(one => "item" in one ? { item: one.item.id } : one);

  test("each group lists exactly the records it counted, for all readers and groupings", () => {
    const status: Grouping = { by: "value", predicate: "status" }, dilution: Grouping = { by: "value", predicate: "dilution" };
    const every: Grouping[][] = [[site], [country], [height], [month], [{ by: "class" }], [status], [site, country], [country, month], [dilution, site], [height, height], [{ by: "class", along: country.along }, dilution]];
    for (const on of [engine, reader(ALL)]) {
      for (const by of every) {
        for (const { key, totals } of data({ by }, on).rows) expect(behind({ by, key: asked(key) }, {}, on).total).toBe(totals.records);
      }
    }
  });

  test("with what each of them states for the attribute", () => {
    const list = (within: Within) => behind(within).data!.matches.map(({ item, values }) => [item.id, ...values!]);
    expect(list({ by: [site], key: [{ item: "basel" }], of: "dilution" })).toEqual([["s1", "100"], ["s2", "neat"]]);
    expect(list({ by: [month], key: [{ none: "unreadable" }], of: "takenOn" })).toEqual([["s4", "last week"]]);
    expect(list({ by: [], key: [], of: "volume" })).toEqual([["s1", "0.1"], ["s2", "0.2"], ["s3", "-1.25"], ["s4"], ["s5", "1.50E1"]]);
  });

  test("and a group that doesn't exist is empty", () => {
    expect(behind({ by: [site], key: [{ item: "ch" }] })).toMatchObject({ total: 0, complete: true });
    expect(behind({ by: [height], key: [{ value: "8" }] })).toMatchObject({ total: 0, complete: true });
    expect(behind({ by: [height], key: [{ item: "ch" }] }).reason).toBe("invalid");
  });
});

describe("what a reader may not see", () => {
  test("changes no number, and adds no group and no hint", () => {
    const questions: Input[] = [
      { of: "volume" }, { by: [site] }, { by: [country], of: "volume" }, { by: [site, month], order: "records", down: true }, { by: [{ by: "value", predicate: "status" }] },
      { of: "status" }, { of: "takenOn", by: [{ by: "class" }] }, { type: "Site", by: [{ by: "record", along: [{ predicate: "taken", direction: "in" }] }] },
    ];
    const without = reader(OPEN, lab(drafts => { drafts.pop(); }));
    for (const question of questions) expect(count(question)).toEqual(count(question, without));
    // The partner proves that there was something to hide.
    const all = reader(ALL);
    expect(data({ of: "volume" }, all).whole).toMatchObject({ records: 6, sum: "1014.05" });
    expect(rows({ by: [site] }, "records", all)).toContainEqual(["oslo", 2]);
    expect(rows({ by: [{ by: "value", predicate: "status" }] }, "records", all)).toContainEqual(["Hidden status", 2]);
    // Two sources state the same volume for sample 1, once as 0.1 and once as 0.10.
    expect(data({ of: "volume" }, all).whole.values).toBe(5);
  });

  test("gets the answer that something invented gets", () => {
    const answers = (id: string) => [
      count({ type: id }), count({ of: id }), count({ by: [{ by: "value", predicate: id }] }), count({ by: [{ by: "record", along: [{ predicate: id, direction: "out" }] }] }),
      count({ by: [{ by: "class", along: [...site.along, { predicate: id, direction: "in" }] }] }),
      ...[{ item: id }, { value: id }, { value: "Hidden status" }].map(key => ask("pattern", { type: "Sample", where: [], within: { by: ["item" in key ? site : { by: "value", predicate: "status" }], key: [key] } })),
      ask("pattern", { type: "Sample", where: [], within: { by: [], key: [], of: id } }),
    ];
    expect(answers("oslo")).toEqual(answers("ghost"));
    expect(answers("oslo").slice(0, 6).map(({ reason }) => reason)).toEqual(Array(6).fill("not-found"));
  });
});

test("malformed questions are refused, never repaired", () => {
  const good = { type: "Sample", where: [], by: [] };
  const hops = (n: number) => Array.from({ length: n }, () => ({ predicate: "taken", direction: "out" }));
  const totals: object[] = [
    { by: undefined }, { by: [site, month, height] }, { by: [{ by: "record" }] }, { by: [{ by: "record", along: [] }] }, { by: [{ by: "record", along: hops(LIMITS.along + 1) }] },
    { by: [{ by: "value" }] }, { by: [{ by: "class", predicate: "height" }] }, { by: [{ by: "class", per: "month" }] }, { by: [{ by: "constructor" }] }, { by: [{ ...month, per: "week" }] },
    { order: "median" }, { order: "sum" }, { down: "yes" }, { keep: { measure: "sum", test: "from", value: "1" } }, { of: "volume", keep: { measure: "sum", test: "is", value: "1" } }, { of: "a b" }, { extra: 1 },
  ];
  for (const change of totals) expect(engine.answer({ v: 1, op: "totals", input: { ...good, ...change } })).toMatchObject({ reason: "invalid", complete: false });
  const withins: object[] = [
    {}, { by: [site], key: [] }, { by: [], key: [{ value: "1" }] }, { by: [site], key: [{}] }, { by: [site], key: [{ item: "basel", none: "missing" }] },
    { by: [site], key: [{ none: "all" }] }, { by: [height], key: [{ value: "x".repeat(4097) }] }, { by: [height], key: [{ value: 80 }] },
  ];
  for (const within of withins) expect(engine.answer({ v: 1, op: "pattern", input: { type: "Sample", where: [], within } })).toMatchObject({ reason: "invalid" });
});

test("the definitions say what an attribute holds, going by what this reader may see", () => {
  const holds = (on: Engine) => ask("schema", {}, on).data!.relationships.flatMap(({ item, holds }) => holds ? [[item.id, holds]] : []);
  // Half of the dilutions are numbers, which is enough to offer adding them up.
  const open = [["dilution", "numbers"], ["height", "numbers"], ["takenOn", "dates"], ["volume", "numbers"]];
  expect(holds(engine)).toEqual(open);
  expect(holds(reader(ALL))).toEqual([...open.slice(0, 2), ["status", "text"], ...open.slice(2)]);
});
