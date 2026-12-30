import { afterAll, describe, expect, test } from "bun:test";
import { awkward, clean, KINDS, lab, make } from "./fixture.ts";
import { readStructure, type Structure } from "./structure.ts";

afterAll(clean);
const table = ({ tables }: Structure, name: string) => tables.find(one => one.name === name)!;
const links = (structure: Structure, name: string) => table(structure, name).links.map(({ columns, table, to }) => `${columns} -> ${table} ${to}`).sort();

describe.each(KINDS)("the structure of a %s database", kind => {
  test("has the tables, columns, keys and links that Django made", async () => {
    const structure = await readStructure((await make(kind, "structure_lab", lab(kind))).connection);
    expect(structure).toMatchObject({ apps: ["lab"], unicode: true });
    expect(structure.tables.filter(({ name }) => name.startsWith("lab_"))).toHaveLength(10);
    const antibody = table(structure, "lab_antibody");
    expect(antibody).toMatchObject({ view: false, key: ["id"], unique: [["catalogue_number"]] });
    expect(antibody.columns.map(({ name, type, nullable }) => [name, type, nullable])).toEqual([
      ["id", "big", false], ["name", "string", false], ["catalogue_number", "string", false], ["clone", "string", false], ["added_on", "date", false], ["price", "decimal", true],
      ["is_conjugated", "boolean", false], ["description", "string", false], ["api_token", "string", false], ["scan", "binary", true], ["target_id", "big", false], ["supplier_id", "big", true],
    ]);
    expect(links(structure, "lab_antibody")).toEqual(["supplier_id -> lab_supplier id", "target_id -> lab_marker id"]);
    expect(table(structure, "lab_dye").key).toEqual(["reagent_ptr_id"]);
  });

  test("is read whatever its tables look like and are called", async () => {
    const structure = await readStructure((await make(kind, "structure_awkward", awkward(kind))).connection);
    expect(table(structure, "order").key).toEqual(["select"]);
    expect(table(structure, 'odd "name".table').columns.map(({ name }) => name)).toEqual(["id", 'it\'s a "name"', "a.b", "größe", "order"]);
    expect(table(structure, "reading")).toMatchObject({ key: ["plate", "place", "taken_on"] });
    expect(links(structure, "reading")).toEqual(["plate,place -> well plate,place"]);
    expect([...links(structure, "room"), ...links(structure, "instrument")]).toEqual(["main_instrument -> instrument id", "room -> room id"]);
    expect(links(structure, "strain")).toEqual(["parent -> strain code"]);
    // Without a primary key, a unique column that is always filled will do.
    expect(table(structure, "shelf").key).toEqual(["code"]);
    expect(table(structure, "loose")).toMatchObject({ view: false, key: [] });
    expect(table(structure, "tall_shelf")).toMatchObject({ view: true, key: [], columns: [{ name: "code" }, { name: "height" }] });
  });
});

test.skipIf(!KINDS.includes("postgres"))("PostgreSQL has comments, lists of values, other schemas and types of its own", async () => {
  const structure = await readStructure((await make("postgres", "structure_types", `
    CREATE TYPE isotype AS ENUM ('IgG2a', 'IgG1');
    CREATE DOMAIN short AS varchar(20) CHECK (value <> '');
    CREATE SCHEMA store;
    CREATE TABLE store.box (id uuid PRIMARY KEY, name short NOT NULL);
    COMMENT ON TABLE store.box IS 'Where things are kept.';
    CREATE TABLE antibody (id serial PRIMARY KEY, kind isotype, synonyms text[], more jsonb, seen timestamp, box uuid REFERENCES store.box, words tsvector, half int GENERATED ALWAYS AS (id / 2) STORED);
    COMMENT ON COLUMN antibody.kind IS 'Class of the heavy chain.';
    CREATE TABLE measured (id int, on_day date, PRIMARY KEY (id, on_day)) PARTITION BY RANGE (on_day);
    CREATE TABLE measured_2026 PARTITION OF measured FOR VALUES FROM ('2026-01-01') TO ('2027-01-01');
    CREATE TABLE secret (id int PRIMARY KEY, name text);
    CREATE UNIQUE INDEX ON antibody (kind) WHERE kind = 'IgG1';
    GRANT USAGE ON SCHEMA store TO reader_structure_types;
    REVOKE SELECT ON secret FROM reader_structure_types;
    GRANT SELECT (id) ON secret TO reader_structure_types;
  `)).connection);
  expect(structure.tables.map(({ schema, name }) => [schema, name])).toEqual([[undefined, "antibody"], [undefined, "measured"], [undefined, "secret"], ["store", "box"]]);
  const antibody = table(structure, "antibody");
  expect(antibody.columns.map(({ name, type }) => [name, type])).toEqual([["id", "integer"], ["kind", "other"], ["synonyms", "list"], ["more", "other"], ["seen", "dateTime"], ["box", "uuid"], ["words", "binary"], ["half", "integer"]]);
  expect(antibody.columns[1]).toMatchObject({ values: ["IgG2a", "IgG1"], comment: "Class of the heavy chain." });
  expect(antibody).toMatchObject({ unique: [], links: [{ columns: ["box"], schema: "store", table: "box", to: ["id"] }] });
  expect(table(structure, "box")).toMatchObject({ comment: "Where things are kept.", columns: [{ type: "uuid" }, { type: "string" }] });
  // A column that this account may not read isn't there for it.
  expect(table(structure, "secret").columns.map(({ name }) => name)).toEqual(["id"]);
});
