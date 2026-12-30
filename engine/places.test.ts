import { describe, expect, test } from "bun:test";
import { LIMITS, type Inputs, type Op, type Reply } from "../contract/explorer.ts";
import { Engine } from "./index.ts";
import { build, open, type Draft } from "./fixture.ts";

const relation = (label: string, iri?: string) => ({ label, category: "relationship" as const, ...(iri ? { iri } : {}) });
const kind = (label: string) => ({ label, category: "class" as const });
const GEO = "http://www.w3.org/2003/01/geo/wgs84_pos#", GEOSPARQL = "http://www.opengis.net/ont/geosparql#", SCHEMA = "https://schema.org/";

/** Samples from sites whose positions are written in every way we know. The partner adds a site, a sample and a second site for sample 1. */
function lab(change: (drafts: Draft[]) => void = () => {}) {
  const drafts: Draft[] = [
    { id: "terms", role: "ontology", items: {
      Sample: kind("Sample"), Site: kind("Site"), Point: kind("Point"), rdf_type: relation("Type"), taken: relation("Taken at"), stored: relation("Stored at"), status: relation("Status"),
      lat: relation("lat", GEO + "lat"), long: relation("long", GEO + "long"), near: relation("Location", GEO + "location"), wkt: relation("As text", GEOSPARQL + "asWKT"), shape: relation("Geometry", GEOSPARQL + "hasGeometry"),
      slat: relation("Breite", SCHEMA + "latitude"), slong: relation("Länge", SCHEMA + "longitude"), sgeo: relation("Geo", SCHEMA + "geo"), dlat: relation("Latitude"), dlong: relation("Decimal longitude"),
    } },
    { id: "a", role: "records", requires: ["terms"], entry: { audience: "open" },
      items: {
        ...Object.fromEntries([1, 2, 3, 4, 5].map(i => ["s" + i, { label: "Sample " + i, type: "Sample" }])),
        ...Object.fromEntries(["basel", "porto", "kyoto", "quito", "hanoi", "tent"].map(id => [id, { label: id[0].toUpperCase() + id.slice(1), type: "Site" }])),
        p1: { label: "Point 1", type: "Point" }, p2: { label: "Point 2", type: "Point" },
      },
      facts: [
        ["s1", "taken", "basel"], ["s2", "taken", "basel"], ["s2", "stored", "basel"], ["s3", "taken", "porto"], ["s3", "stored", "basel"], ["s4", "taken", "tent"],
        ["kyoto", "shape", "p1"], ["hanoi", "sgeo", "p2"],
      ],
      values: [
        ["basel", "lat", "47.5596", "decimal"], ["basel", "long", "7.5886", "decimal"], ["porto", "slat", "41.1579"], ["porto", "slong", "-8.6291"],
        ["p1", "wkt", "POINT(135.7681 35.0116)"], ["quito", "wkt", "<http://www.opengis.net/def/crs/EPSG/0/4326> Point Z (-0.1807 -78.4678 2850)"],
        ["p2", "slat", "21.0278"], ["p2", "slong", "105.8342"], ["tent", "dlat", "12.5"],
      ] },
    { id: "b", role: "records", requires: ["terms"], entry: { audience: "partner" },
      items: { s1: { label: "Sample 1", type: "Sample" }, s6: { label: "Sample 6", type: "Sample" }, oslo: { label: "Oslo", type: "Site" }, tent: { label: "Tent", type: "Site" } },
      facts: [["s1", "taken", "oslo"], ["s6", "taken", "oslo"]],
      values: [["oslo", "lat", "59.9139"], ["oslo", "long", "10.7522"], ["tent", "dlong", "8.25"]] },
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
const data = (input: Inputs["places"], on = engine) => ask("places", input, on).data!;
const everything = (type: string) => ({ type, where: [] });
/** Each place as whose it is, where, and how many records it shows. */
const list = (input: Inputs["places"], on = engine) => data(input, on).places.map(({ of, latitude, longitude, count }) => [of.id, latitude, longitude, count]);
/** One site with these statements about it, and what comes of them. */
const site = (...values: [string, string][]) => {
  const { places, own, unusable, missing } = data({ ids: ["x"] }, reader(OPEN, lab(([, a]) => {
    a.items!.x = { label: "X", type: "Site" };
    a.values!.push(...values.map(([predicate, value]): [string, string, string] => ["x", predicate, value]));
  })));
  return places.length ? [places[0].latitude, places[0].longitude] : { own, unusable, missing };
};

describe("a record's own position", () => {
  test("comes from the vocabularies people use, from a point of its own, or from plain names", () => {
    expect(list(everything("Site"))).toEqual([["basel", 47.5596, 7.5886, 1], ["hanoi", 21.0278, 105.8342, 1], ["kyoto", 35.0116, 135.7681, 1], ["porto", 41.1579, -8.6291, 1], ["quito", -0.1807, -78.4678, 1]]);
    expect(site(["dlat", "1.5"], ["dlong", "2.25"])).toEqual([1.5, 2.25]);
    expect(site(["wkt", " point ( 7 -3e1 ) "])).toEqual([-30, 7]);
    expect(site(["wkt", "<http://www.opengis.net/def/crs/OGC/1.3/CRS84>POINT(-180 90)"])).toEqual([90, -180]);
    // About a metre.
    expect(site(["lat", "1.2345678"], ["long", "-0.0000049"])).toEqual([1.23457, 0]);
  });

  test("is left out and counted when it is out of range, half missing or contradicts itself", () => {
    const unusable = { own: 0, unusable: 1, missing: 0 };
    for (const values of [
      [["lat", "90.1"], ["long", "0"]], [["lat", "0"], ["long", "-180.5"]], [["lat", "47"]], [["long", "7"]], [["lat", "north"], ["long", "7"]], [["lat", ""], ["long", "7"]],
      [["lat", "1"], ["lat", "2"], ["long", "7"]], [["lat", "1"], ["long", "2"], ["wkt", "POINT(7 47)"]], [["wkt", "POINT EMPTY"]], [["wkt", "LINESTRING(1 2, 3 4)"]], [["wkt", "<https://example.org/other>POINT(1 2)"]],
    ] as [string, string][][]) expect(site(...values)).toEqual(unusable);
    // The same place said twice is one place.
    expect(site(["lat", "47.0"], ["lat", "47"], ["long", "7"], ["wkt", "POINT(7 47)"])).toEqual([47, 7]);
    for (const [predicate, text] of [["status", "open"], ["near", "by the river"]]) expect(site([predicate, text])).toEqual({ own: 0, unusable: 0, missing: 1 });
    expect(data(everything("Site"))).toMatchObject({ own: 5, linked: 0, unusable: 1, missing: 0, repeated: 0 });
  });

  test("isn't seen in one plain name without the other", () => {
    const alone = reader(["terms", "a"], build([
      { id: "terms", role: "ontology", items: { Site: kind("Site"), text: relation("Long") } },
      { id: "a", role: "records", requires: ["terms"], items: { x: { label: "X", type: "Site" } }, values: [["x", "text", "A long description"]] },
    ]));
    expect(data(everything("Site"), alone)).toMatchObject({ places: [], unusable: 0, missing: 1 });
    expect(ask("schema", {}, alone).data!.places).toBe(0);
    expect(ask("schema", {}).data!.places).toBe(7);
  });
});

describe("a record without a position", () => {
  test("stands where it links to, and the reply says whose place that is and why", () => {
    const { places, ...counts } = data(everything("Sample"));
    expect(places.map(({ of, owners, count, first, linked, by }) => [of.id, owners, count, first.id, linked, by.map(({ id }) => id).sort()])).toEqual([
      ["basel", 1, 3, "s1", 3, ["stored", "taken"]], ["porto", 1, 1, "s3", 1, ["taken"]],
    ]);
    // Sample 3 is at two places, sample 4 at a site with half a position, and sample 5 nowhere.
    expect(counts).toEqual({ own: 0, linked: 3, unusable: 0, missing: 2, repeated: 1 });
    // A link the other way round leads nowhere: a site isn't where its samples are.
    expect(data({ ids: ["tent"] })).toMatchObject({ places: [], unusable: 1 });
  });

  test("shares a place with whatever else is there", () => {
    const { places } = data({ ids: ["s1", "basel", "s2", "kyoto", "p1"] });
    expect(places.map(({ of, count, linked, ids }) => [of.id, count, linked, ids])).toEqual([["basel", 3, 2, ["s1", "basel", "s2"]], ["kyoto", 2, 0, ["kyoto", "p1"]]]);
    expect(places[1].owners).toBe(2);
    expect(data({ ids: ["s1", "s1"] }).places[0].count).toBe(1);
  });
});

test("the records at each place can be listed, and are the ones that were counted", () => {
  for (const on of [engine, reader(ALL)]) {
    for (const question of [everything("Sample"), everything("Site"), { type: "Sample", where: [{ predicate: "stored", direction: "out" as const }] }]) {
      for (const { latitude, longitude, count, first } of data(question, on).places) {
        const reply = ask("pattern", { ...question, at: { latitude, longitude } }, on);
        expect(reply.total).toBe(count);
        expect(reply.data!.matches[0].item.id).toBe(first.id);
      }
    }
  }
  expect(ask("pattern", { ...everything("Sample"), at: { latitude: 0, longitude: 0 } })).toMatchObject({ total: 0, complete: true });
});

test("a record with several classes is on the map of each, and every map has as many records as the question", () => {
  const found = [["basel", "rdf_type", "Harbour"], ["s1", "rdf_type", "Harbour"]] as [string, string, string][];
  const sorted = reader([...OPEN, "found"], lab(drafts => {
    Object.assign(drafts[0].items!, { Harbour: kind("Harbour"), own: { label: "Own rule", category: "rule" } });
    drafts.push({ id: "found", role: "conclusions", requires: ["a", "terms"], entry: { audience: "open" }, facts: found, proofs: found.map(() => ["own", [], []]) });
  }));
  expect(list(everything("Harbour"), sorted)).toEqual([["basel", 47.5596, 7.5886, 2]]);
  expect(list(everything("Site"), sorted)).toEqual(list(everything("Site")));
  for (const { item, records } of ask("schema", {}, sorted).data!.classes) {
    const { own, linked, unusable, missing } = data(everything(item.id), sorted);
    expect(own + linked + unusable + missing).toBe(records);
  }
});

test("places come in pages, the fullest first, with an exact total", () => {
  const first = ask("places", { ...everything("Site"), limit: 2 });
  expect(first).toMatchObject({ returned: 2, total: 5, complete: false, reason: "page", data: { own: 5, unusable: 1 } });
  const rest = ask("places", { ...everything("Site"), limit: 3, cursor: first.next });
  expect(rest).toMatchObject({ returned: 3, total: 5, complete: true });
  expect([...first.data!.places, ...rest.data!.places].map(({ of }) => of.id)).toEqual(["basel", "hanoi", "kyoto", "porto", "quito"]);
});

describe("what a reader may not see", () => {
  test("moves no record, adds no place and changes no count", () => {
    const without = reader(OPEN, lab(drafts => { drafts.pop(); }));
    for (const input of [everything("Sample"), everything("Site"), { ids: ["s1", "s4", "tent", "basel"] }]) expect(ask("places", input)).toEqual(ask("places", input, without));
    expect(ask("schema", {})).toEqual(ask("schema", {}, without));
    // The partner completes the tent's position, and knows where else sample 1 was taken.
    const all = reader(ALL);
    expect(list(everything("Sample"), all)).toEqual([["basel", 47.5596, 7.5886, 3], ["oslo", 59.9139, 10.7522, 2], ["porto", 41.1579, -8.6291, 1], ["tent", 12.5, 8.25, 1]]);
    expect(data(everything("Site"), all)).toMatchObject({ own: 7, unusable: 0 });
  });

  test("gets the answer that something invented gets", () => {
    const answers = (id: string) => [ask("places", everything(id)), ask("places", { ids: [id] }), ask("places", { ids: ["s1", id] }), ask("places", { type: "Sample", where: [{ predicate: "taken", direction: "out", item: id }] })];
    expect(answers("oslo")).toEqual(answers("ghost"));
    expect(answers("oslo").map(({ reason }) => reason)).toEqual(Array(4).fill("not-found"));
    // A place that only others can see is as empty as the sea.
    const at = (latitude: number, longitude: number) => ask("pattern", { ...everything("Sample"), at: { latitude, longitude } });
    expect(at(59.9139, 10.7522)).toEqual(at(1, 1));
  });
});

test("malformed requests are refused, never repaired", () => {
  const bad: object[] = [
    {}, { ids: [] }, { ids: ["a b"] }, { ids: Array.from({ length: LIMITS.maxPage + 1 }, (_, i) => "s" + i) }, { type: "Site" }, { where: [] }, { ids: ["s1"], type: "Site", where: [] }, { ids: ["s1"], where: [] }, { ...everything("Site"), at: {} },
  ];
  for (const input of bad) expect(engine.answer({ v: 1, op: "places", input })).toMatchObject({ reason: "invalid", complete: false });
  for (const at of [{}, { latitude: 91, longitude: 0 }, { latitude: 0 }, { latitude: "0", longitude: 0 }, { latitude: 0, longitude: 0, height: 1 }]) {
    expect(engine.answer({ v: 1, op: "pattern", input: { ...everything("Site"), at } })).toMatchObject({ reason: "invalid" });
  }
});
