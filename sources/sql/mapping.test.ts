import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { awkward, clean, lab, make } from "./fixture.ts";
import { guess } from "./guess.ts";
import { bind, parseMapping, type Mapping } from "./mapping.ts";
import { readStructure, type Column, type Structure, type Table, type Type } from "./structure.ts";

afterAll(clean);
/** A table in short: "id:big name:string? marker_id>marker". The first column is the key. */
function table(name: string, columns: string, more: Partial<Table> = {}): Table {
  const parts = columns.split(" ").map(column => /^([^:>?]+)(?::(\w+))?(?:>(\w+))?(\?)?$/.exec(column)!);
  return {
    name, view: false, key: [parts[0][1]], unique: [], columns: parts.map(([, name, type = "big", , nullable]): Column => ({ name, type: type as Type, nullable: !!nullable })),
    links: parts.filter(([, , , to]) => to).map(([, column, , to]) => ({ columns: [column], table: to, to: ["id"] })), ...more,
  };
}
const structure = (tables: Table[], apps: string[] = []): Structure => ({ tables, apps, unicode: true });
const labels = ({ classes }: Mapping) => classes.map(({ id, label }) => `${id}: ${label}`);

describe("a guess", () => {
  test("turns Django's tables into classes, attributes and links with readable names", async () => {
    const { mapping, leftOut } = guess([{ id: "lab", structure: await readStructure((await make("sqlite", "guess_lab", lab("sqlite"))).connection) }]);
    expect(mapping).toMatchObject({ v: 1, title: "Lab", base: "https://example.org/lab/" });
    expect(labels(mapping)).toEqual(["Antibody: Antibody", "CellType: Cell type", "Dye: Dye", "Experiment: Experiment", "Marker: Marker", "Reagent: Reagent", "Sample: Sample", "Staining: Staining", "Supplier: Supplier"]);
    expect(mapping.classes[0]).toEqual({
      id: "Antibody", label: "Antibody", source: "lab", table: "lab_antibody", key: ["id"], name: "name", code: "catalogue_number", about: "description",
      attributes: [
        { id: "Antibody_clone", column: "clone", label: "Clone", datatype: "string" }, { id: "Antibody_added_on", column: "added_on", label: "Added on", datatype: "date" },
        { id: "Antibody_price", column: "price", label: "Price", datatype: "decimal" }, { id: "Antibody_is_conjugated", column: "is_conjugated", label: "Is conjugated", datatype: "boolean" },
      ],
    });
    expect(mapping.links).toContainEqual({ id: "Antibody_target", label: "Target", from: "Antibody", to: "Marker", columns: ["target_id"] });
    // A table that only joins two others is a link. One that says more stays a class with two.
    expect(mapping.links).toContainEqual({ id: "CellType_markers", label: "Markers", from: "CellType", to: "Marker", through: { table: "lab_celltype_markers", from: ["celltype_id"], to: ["marker_id"] } });
    expect(mapping.links.filter(({ from }) => from === "Staining").map(({ to }) => to)).toEqual(["Antibody", "Experiment"]);
    expect(mapping.classes.find(({ id }) => id === "Dye")).toMatchObject({ broader: "Reagent", attributes: [{ id: "Dye_wavelength" }] });
    expect([...leftOut.values()]).toEqual([4, 2, 1, 1]);
  });

  test("leaves out what sounds private, and says how much", () => {
    const { mapping, leftOut } = guess([{ id: "x", structure: structure([
      table("person", "id name:string password:string api_key:string apiKey:string sessionId:string e_mail:string emailAddress:string pwd:string refresh_token:string password_hash:string photo:binary? monkey:string keyboard:string"),
      // In a lab, these are results.
      table("reading", "id secretion_level:double secreted_cytokine:string salt_mm:double"),
      table("newsletter", "email:string name:string"), table("auth_user", "id username:string"), table("schema_migrations", "id"), table("note", "id text:string written_by>auth_user"),
    ]) }]);
    expect(labels(mapping)).toEqual(["Person: Person", "Reading: Reading", "Note: Note"]);
    expect(mapping.classes[0].attributes.map(({ label }) => label)).toEqual(["Monkey", "Keyboard"]);
    expect(mapping.classes[1].attributes.map(({ column }) => column)).toEqual(["secretion_level", "secreted_cytokine", "salt_mm"]);
    expect(JSON.stringify(mapping)).not.toMatch(/pass|token|mail|session|user/i);
    expect([...leftOut]).toEqual([["tables that a framework such as Django keeps for itself", 2], ["tables and views without a key, so nothing can point at a row of theirs", 1],
      ["columns whose names sound private, such as password, token or email", 9], ["columns with files, images or other content that isn't text", 1], ["links to a table that is left out", 1]]);
  });

  test("finds good names for tables of any style", () => {
    const names = (...tables: Table[]) => labels(guess([{ id: "x", structure: structure(tables) }]).mapping).map(name => name.split(": ")[1]);
    expect(names(table("antibodies", "id name:string"), table("staining_boxes", "id"), table("test", "id day:date antibody_id>antibodies staining_box_id>staining_boxes"))).toEqual(["Antibody", "Staining box", "Test"]);
    expect(names(table("tbl_species", "id"), table("tbl_sample", "id species_id>tbl_species"))).toEqual(["Species", "Sample"]);
    expect(names(table("cell_line", "id"), table("cultureVessel", "id"), table("PCR_RUN", "id"), table("DNA", "id"))).toEqual(["Cell line", "Culture vessel", "Pcr run", "DNA"]);
    expect(guess([{ id: "x", structure: structure([table("größe", "id"), table("条件", "id"), table("实验", "id")]) }]).mapping.classes.map(({ id, label }) => [id, label])).toEqual([["Gro_e", "Größe"], ["Class", "条件"], ["Class_2", "实验"]]);
  });

  test("tells tables of one name apart by app, schema or database", () => {
    const apps = structure([table("lab_item", "id"), table("store_item", "id"), table("store_order", "id")], ["lab", "store"]);
    expect(labels(guess([{ id: "x", structure: apps }]).mapping)).toEqual(["LabItem: Lab item", "StoreItem: Store item", "Order: Order"]);
    expect(labels(guess([{ id: "x", structure: structure([table("box", "id"), table("box", "id", { schema: "store" })]) }]).mapping)).toEqual(["Box: Box", "StoreBox: Store box"]);
    expect(labels(guess(["one", "two"].map(id => ({ id, structure: structure([table("box", "id")]) }))).mapping)).toEqual(["OneBox: One box", "TwoBox: Two box"]);
  });

  test("keeps every identifier short enough and different", () => {
    const long = "a_table_with_a_name_that_goes_on_and_on_and_on_until_nobody_reads_it";
    const { mapping } = guess([{ id: "x", structure: structure([table(long + "_1", `id ${long}:string ${long}s:string target_id>target target:string`), table(long + "_2", "id"), table("target", "id")]) }]);
    const ids = [...mapping.classes.flatMap(({ id, attributes }) => [id, ...attributes.map(({ id }) => id)]), ...mapping.links.map(({ id }) => id)];
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.filter(id => id.length > 64)).toEqual([]);
    expect(parseMapping(JSON.stringify(mapping), "x")).toEqual(mapping);
  });

  test("of the most awkward tables is a valid mapping that fits them", async () => {
    const found = await readStructure((await make("sqlite", "guess_awkward", awkward("sqlite"))).connection);
    const { mapping } = guess([{ id: "x", structure: found }]);
    const model = bind(parseMapping(JSON.stringify(mapping), "x"), new Map([["x", found]]));
    expect(model.links.find(({ id }) => id === "Reading_well")).toMatchObject({ columns: [{ name: "plate" }, { name: "place" }], toColumns: [{ name: "plate" }, { name: "place" }] });
    expect(mapping.classes.map(({ table }) => table)).not.toContain("loose");
  });
});

describe("a mapping", () => {
  const good: Mapping = {
    v: 1, title: "Example", base: "https://example.org/x/",
    classes: [
      { id: "Marker", label: "Marker", source: "x", table: "marker", key: ["id"], name: "name", attributes: [{ id: "Marker_gene", column: "gene", label: "Gene", datatype: "string" }] },
      { id: "Antibody", label: "Antibody", source: "x", table: "antibody", key: ["id"], attributes: [] },
      { id: "Dye", label: "Dye", source: "x", table: "dye", key: ["id"], broader: "Antibody", attributes: [] },
    ],
    links: [{ id: "Antibody_target", label: "Target", from: "Antibody", to: "Marker", columns: ["marker"] }],
  };
  const found = structure([table("marker", "id name:string gene:string photo:binary"), table("antibody", "id marker"), table("dye", "id")]);
  const refused = (change: (copy: Mapping) => void) => {
    const copy = structuredClone(good);
    change(copy);
    try {
      bind(parseMapping(JSON.stringify(copy), "mapping.json"), new Map([["x", found]]));
      return "";
    } catch (error) {
      return (error as Error).message;
    }
  };

  test("that is right fits its tables", () => {
    expect(refused(() => {})).toBe("");
    const { classes: [, antibody, dye], links } = bind(good, new Map([["x", found]]));
    expect(dye.root).toBe(antibody);
    expect(links[0].toColumns[0]).toBe(bind(good, new Map([["x", found]])).links[0].toColumns[0]);
  });

  test("that is wrong is refused, with the place and without what is there", () => {
    const cases: [string, (copy: Mapping) => void][] = [
      ["mapping.json: has a field that Procyon doesn't know", copy => { Object.assign(copy, { canary: 1 }); }],
      ["mapping.json: v is not allowed", copy => { Object.assign(copy, { v: 2 }); }],
      ["mapping.json: base is not allowed", copy => { copy.base = "https://example.org/canary"; }],
      ["mapping.json: classes[1]: has a field that Procyon doesn't know", copy => { Object.assign(copy.classes[1], { sql: "canary" }); }],
      ["mapping.json: classes[0]: key is missing", copy => { delete (copy.classes[0] as Partial<Mapping["classes"][0]>).key; }],
      ["mapping.json: classes[0]: id is not allowed", copy => { copy.classes[0].id = "Canary\"-1"; }],
      ["mapping.json: classes[0]: id is not allowed", copy => { copy.classes[0].id = "rdf"; }],
      ["mapping.json: classes[1]: id is already in use", copy => { copy.classes[1].id = "Marker"; }],
      ["mapping.json: classes[0].attributes[0]: id must start with the id of its class", copy => { copy.classes[0].attributes[0].id = "canary"; }],
      ["mapping.json: classes[0].attributes[0]: datatype is not allowed", copy => { Object.assign(copy.classes[0].attributes[0], { datatype: "canary" }); }],
      ["mapping.json: classes[1]: broader must name another class", copy => { copy.classes[1].broader = "Dye"; }],
      ["mapping.json: classes[2]: name, code and about belong", copy => { copy.classes[2].name = "canary"; }],
      ["mapping.json: links[0]: from and to must be classes", copy => { copy.links[0].to = "Canary"; }],
      ["mapping.json: links[0]: needs either columns or through", copy => { delete copy.links[0].columns; }],
      ["mapping.json: links[0]: has more columns on one side", copy => { copy.links[0].columns = ["marker", "canary"]; }],
      ["mapping: classes[0]: the table isn't in x", copy => { copy.classes[0].table = "canary; DROP TABLE marker"; }],
      ["mapping: classes[0]: there is no database called that", copy => { copy.classes[0].source = "canary"; }],
      ["mapping: classes[0]: a column isn't in the table", copy => { copy.classes[0].name = "canary"; }],
      ["mapping: classes[0]: a column holds something that can't be shown", copy => { copy.classes[0].name = "photo"; }],
      ["mapping: links[0]: a column isn't in the table", copy => { copy.links[0].columns = ["canary"]; }],
    ];
    for (const [message, change] of cases) {
      const said = refused(change);
      expect(said).toStartWith(message);
      expect(said.toLowerCase()).not.toContain("canary");
    }
    expect(() => parseMapping("{canary", "mapping.json")).toThrow("mapping.json: not valid JSON");
  });
});

test("the example in the document can be used as it is", async () => {
  const [example] = /(?<=```json\n)\{\n {2}"v": 1, "title"[^]*?(?=\n```)/.exec(readFileSync(join(import.meta.dir, "../../docs/databases.md"), "utf8"))!;
  const structures = new Map([["lab", await readStructure((await make("sqlite", "documented", lab("sqlite"))).connection)]]);
  expect(bind(parseMapping(example, "databases.md"), structures).links.map(({ id }) => id)).toEqual(["Antibody_target", "CellType_markers"]);
});
