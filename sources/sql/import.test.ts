import { afterAll, describe, expect, test } from "bun:test";
import { Export } from "../export.ts";
import { awkward, clean, KINDS, lab, make } from "./fixture.ts";
import { guess } from "./guess.ts";
import { importSql } from "./import.ts";
import { bind, type Mapping } from "./mapping.ts";
import type { Database } from "./connect.ts";
import { readStructure } from "./structure.ts";

afterAll(clean);
/** Every statement in short, such as `Antibody-4 Antibody_target Marker-4`. */
async function read(databases: Database[], change: (mapping: Mapping) => void = () => {}) {
  const structures = new Map(await Promise.all(databases.map(async one => [one.id, await readStructure(one)] as const)));
  const { mapping } = guess([...structures].map(([id, structure]) => ({ id, structure })));
  change(mapping);
  let text = "";
  const to = new Export(mapping.base, lines => { text += lines; });
  const summary = await importSql(databases, bind(mapping, structures), () => to);
  return { summary, text, lines: text.trim().split("\n").map(line => line.replace(/<[^>]*[#/]([^>#/]+)>/g, "$1").replace(/ \.$/, "")) };
}

describe.each(KINDS)("a snapshot of a %s database", kind => {
  test("has every record, value and link, and the same bytes each time", async () => {
    const { connection } = await make(kind, "import_lab", lab(kind));
    const { summary, text, lines } = await read([connection]);
    expect(summary).toEqual({ classes: 9, records: 154, links: 245, leftOut: new Map() });
    for (const line of ['CellType label "Cell type"', "Antibody_target range Marker", "Dye subClassOf Reagent", "Antibody-4 type Antibody", 'Antibody-4 label "Anti-CD14 (4)"', 'Antibody-4 identifier "AB-004"',
      'Antibody-1 description "Made up. It is the 1th antibody of this example."', 'Antibody-4 Antibody_added_on "2026-04-04"^^date', 'Antibody-4 Antibody_is_conjugated "true"^^boolean', 'Sample-10 Sample_volume "2.75"^^double',
      "Antibody-4 Antibody_target Marker-4", "CellType-2 CellType_parent CellType-1", "CellType-2 CellType_markers Marker-1", "CellType-2 CellType_markers Marker-2",
      // A row in the table of a narrower class is the same record, which then belongs to both.
      "Reagent-2 type Reagent", "Reagent-2 type Dye", 'Reagent-2 Dye_wavelength "519"^^integer']) expect(lines).toContain(line);
    expect(lines).toContain(`Sample-4 Sample_collected_at "2026-04-04T03:15:00${kind === "sqlite" ? "" : "Z"}"^^dateTime`);
    expect(lines.filter(line => line.startsWith("Antibody-5 Antibody_price"))).toEqual([]);
    expect(text).not.toContain("not-a-real");
    expect((await read([connection])).text).toBe(text);
  });

  test("keeps odd keys, names and content in their place", async () => {
    const { connection } = await make(kind, "import_awkward", awkward(kind));
    const { summary, lines } = await read([connection]);
    expect(summary).toMatchObject({ classes: 11, records: 32, links: 20 });
    for (const line of ['Strain--QzU3QkwvNg label "C57BL/6"', "Strain--LWRhc2g Strain_parent Strain--QzU3QkwvNg", 'Thing-1 label "Émile–X"', 'Thing-2 label "Thing 2"', 'Thing-3 label "Thing 3"',
      "Well-P1-A1 Well_plate Plate-P1", 'Well--WyJQIDIiLCJBMSJd label "Well P 2, A1"', "Room-1 Room_main_instrument Instrument-1", "Instrument-1 Instrument_room Room-1", "Thing-1 Thing_similar_things Thing-1",
      'OddNameTable-2 OddNameTable_it_s_a_name "Größe 2; DROP TABLE plate; --"']) expect(lines).toContain(line);
    // A joining table can say the same thing twice. It is one link.
    expect(lines.filter(line => line.startsWith("Thing-1 Thing_tag "))).toEqual(["Thing-1 Thing_tag Tag-1", "Thing-1 Thing_tag Tag-2"]);
    expect(new Set(lines).size).toBe(lines.length);
  });
});

test("links can lead from one database to another, by a value that both have", async () => {
  const [own, reference] = await Promise.all([make("sqlite", "own", lab("sqlite")), make("sqlite", "reference", `
    CREATE TABLE gene (symbol varchar(20) NOT NULL PRIMARY KEY, title varchar(80) NOT NULL);
    INSERT INTO gene VALUES ('CD4', 'CD4 molecule'), ('CD8A', 'CD8 subunit alpha'), ('NCAM1', 'neural cell adhesion molecule 1'), ('cd19', 'written another way');
    CREATE TABLE study (id integer PRIMARY KEY, name text NOT NULL, gene text);
    INSERT INTO study VALUES (1, 'First study', 'CD4'), (2, 'Second study', 'CD4'), (3, 'Third study', NULL);`)]);
  const { summary, lines } = await read([own.connection, reference.connection], ({ links }) => {
    links.push({ id: "Marker_gene", label: "Gene", from: "Marker", to: "Gene", columns: ["gene_symbol"] },
      { id: "Marker_study", label: "Studied in", from: "Marker", to: "Study", columns: ["gene_symbol"], toColumns: ["gene"] },
      { id: "CellType_genes", label: "Genes", from: "CellType", to: "Gene", through: { table: "lab_celltype_markers", from: ["celltype_id"], to: ["marker_id"] } });
  });
  expect(lines.filter(line => / Marker_(gene|study) /.test(line))).toEqual(["Marker-2 Marker_gene Gene-CD4", "Marker-3 Marker_gene Gene-CD8A", "Marker-6 Marker_gene Gene-NCAM1", "Marker-2 Marker_study Study-1", "Marker-2 Marker_study Study-2"]);
  // The rest have no gene or study of that name, and say so. The last link compares numbers with names, which never fits.
  expect([...summary.leftOut]).toEqual([["links to rows that don't exist", 3 + 5 + 8]]);
});

test("a link to a row that is gone is left out and counted", async () => {
  const { connection } = await make("sqlite", "dangling", `
    CREATE TABLE box (id integer PRIMARY KEY, name text); CREATE TABLE tube (id integer PRIMARY KEY, name text, box_id integer REFERENCES box (id));
    CREATE TABLE lid (box_ptr_id integer PRIMARY KEY REFERENCES box (id), colour text);
    INSERT INTO box VALUES (1, 'Box 1'); INSERT INTO tube VALUES (1, 'a', 1), (2, 'b', 9), (3, 'c', NULL); INSERT INTO lid VALUES (1, 'red'), (9, 'blue');`);
  const { summary, lines } = await read([connection]);
  expect(summary).toMatchObject({ records: 4, links: 1, leftOut: new Map([["links to rows that don't exist", 1]]) });
  expect(lines.filter(line => line.includes("Box-9"))).toEqual([]);
});
