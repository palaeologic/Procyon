import { describe, expect, test } from "bun:test";
import { build, open, type Draft } from "./fixture.ts";
import { Names } from "./names.ts";

type Items = NonNullable<Draft["items"]>;
const [CLASS, RELATIONSHIP] = [{ category: "class" as const }, { category: "relationship" as const }];
const STANDARD: Items = { rdf_type: { label: "Type", ...RELATIONSHIP }, rdfs_domain: { label: "Starts from", ...RELATIONSHIP }, rdfs_range: { label: "Leads to", ...RELATIONSHIP }, rdfs_subClassOf: { label: "Kind of", ...RELATIONSHIP } };

/** Names by identifier, for definitions with `domain` and `range` written as `relationship: [from, to]`. */
function names(classes: Record<string, string>, relationships: Record<string, [label: string, from?: string, to?: string]> = {}, kinds: [string, string][] = [], records: Draft[] = []) {
  const items: Items = { ...STANDARD };
  const facts: Draft["facts"] = kinds.map(([narrow, broad]) => [narrow, "rdfs_subClassOf", broad]);
  for (const [id, label] of Object.entries(classes)) items[id] = { label, ...CLASS };
  for (const [id, [label, from, to]] of Object.entries(relationships)) {
    items[id] = { label, ...RELATIONSHIP };
    if (from) facts.push([id, "rdfs_domain", from]);
    if (to) facts.push([id, "rdfs_range", to]);
  }
  const scope = open(build([{ id: "terms", role: "ontology", items, facts }, ...records]), ["terms", ...records.map(({ id }) => id)]);
  const all = new Names(scope), at = (id: string) => scope.find(id)!;
  return {
    type: (id: string) => all.type(at(id)), list: (id: string) => all.list(at(id)),
    field: (id: string, way: "out" | "in" | "value", on?: string) => all.field(at(id), way, on !== undefined && all.fits(at(id), way, at(on))),
    types: Object.keys(classes).map(id => all.type(at(id))), fields: Object.keys(relationships).map(id => all.field(at(id), "out", false)),
  };
}

describe("names for classes", () => {
  test("come from identifiers where people can read them, and else from labels", () => {
    const { type, list } = names({
      HelperTCell: "T helper cell", CL_0000084: "T cell", GO0005634: "Nucleus", x1234567890abcdefghijkl: "Zellkern, groß", "3d-model": "Model", lab_animal: "Animal", x0987654321abcdefghijkl: "細胞",
    });
    expect(["HelperTCell", "CL_0000084", "GO0005634", "x1234567890abcdefghijkl", "3d-model", "lab_animal"].map(type)).toEqual(["HelperTCell", "TCell", "Nucleus", "ZellkernGro", "_3dModel", "LabAnimal"]);
    expect(["HelperTCell", "CL_0000084", "GO0005634", "lab_animal"].map(list)).toEqual(["helperTCells", "tCells", "nucleuses", "labAnimals"]);
    // Nothing in this label is a letter that GraphQL knows.
    expect(type("x0987654321abcdefghijkl")).toBe("X0987654321abcdefghijkl");
  });

  test("get a plural that is easy to guess", () => {
    const { list } = names({ Antibody: "", Assay: "", Class: "", Batch: "", Box: "", Species: "", Data: "", HLAType: "", DNA: "", CD4Count: "" });
    expect(["Antibody", "Assay", "Class", "Batch", "Box", "Species", "Data", "HLAType", "DNA", "CD4Count"].map(list))
      .toEqual(["antibodies", "assays", "classes", "batches", "boxes", "species", "data", "hlaTypes", "dnas", "cd4Counts"]);
  });
});

describe("names for attributes and links", () => {
  test("leave out the class in front where only one relationship would have that name", () => {
    const { field } = names({ Antibody: "Antibody", Assay: "Assay", Marker: "Marker" }, {
      Antibody_clone: ["Clone", "Antibody"], Antibody_target: ["Target", "Antibody", "Marker"], Assay_target: ["Target", "Assay", "Marker"], Antibody_added_on: ["Added", "Antibody"], binds: ["Binds", "Antibody"],
    });
    expect(["Antibody_clone", "Antibody_target", "Antibody_added_on", "binds"].map(id => field(id, "out", "Antibody"))).toEqual(["clone", "target", "addedOn", "binds"]);
    expect(field("Assay_target", "out", "Assay")).toBe("target");
    // Both arrive at a marker, so there the short name would mean two things.
    expect([field("Antibody_target", "in", "Marker"), field("Assay_target", "in", "Marker")]).toEqual(["inverseAntibodyTarget", "inverseAssayTarget"]);
    // On a class that the definitions don't mention, a name says where it comes from.
    expect(field("Antibody_target", "out", "Assay")).toBe("antibodyTarget");
  });

  test("keep the class in front where a broader class has the same name", () => {
    const { field } = names({ Reagent: "Reagent", Antibody: "Antibody", Sample: "Sample" },
      { Reagent_supplier: ["Supplier", "Reagent"], Antibody_supplier: ["Supplier", "Antibody"], Sample_supplier: ["Supplier", "Sample"] }, [["Antibody", "Reagent"]]);
    expect([field("Reagent_supplier", "out", "Reagent"), field("Antibody_supplier", "out", "Antibody"), field("Sample_supplier", "out", "Sample")]).toEqual(["reagentSupplier", "antibodySupplier", "supplier"]);
  });

  test("never take the place of what every record has", () => {
    const { field } = names({ Sample: "Sample" }, { Sample_id: ["Id", "Sample"], Sample_type: ["Type", "Sample"], label: ["Label", "Sample"], description: ["Description"] });
    expect([field("Sample_id", "out", "Sample"), field("Sample_type", "out", "Sample"), field("label", "out", "Sample"), field("description", "out")]).toEqual(["sampleId", "sampleType", "label2", "description2"]);
  });
});

describe("no two names collide", () => {
  test("not with each other, with what is made from them, or with GraphQL's own", () => {
    const awkward = {
      Record: "Record", record: "Record", RECORD: "RECORD", Query: "Query", String: "String", Value: "Value", Kind: "Kind", Antibody: "Antibody", antibody: "Antibody", "anti-body": "Anti body", Anti_body: "Anti body",
      AntibodyList: "List of antibodies", AntibodyWhere: "Where", OtherAntibody: "Other antibody", Antibodies: "Antibodies", CL_0000001: "Antibody", CL_0000002: "Antibody", __Type: "Type", Int: "?", x2: "", _: "_", __: "__",
    };
    const { types } = names(awkward);
    const forms = types.flatMap(name => [name, "Other" + name, ...["List", "Links", "Link", "Where", "LinkWhere"].map(end => name + end)]);
    expect(new Set(forms).size).toBe(forms.length);
    for (const name of forms) expect(name).toMatch(/^(?!__)[_A-Za-z][_0-9A-Za-z]*$/);
    for (const taken of ["Record", "Query", "String", "Int", "Value", "Kind", "Fact"]) expect(types).not.toContain(taken);
    const { fields } = names({ A: "A" }, Object.fromEntries(["target", "Target", "TARGET", "tar_get", "inverseTarget", "inverse_target", "targetValues", "targetLinks", "A_target", "A_Target", "id", "x1", "x2"].map(id => [id, ["Target", "A"]])));
    const derived = fields.flatMap(name => [name, "inverse" + name[0].toUpperCase() + name.slice(1), name + "Values", name + "Links"]);
    expect(new Set(derived).size).toBe(derived.length);
  });
});

test("the same definitions give the same names, whatever the records are and in whatever order things come", () => {
  const classes = { Marker: "Marker", marker: "Marker", Antibody: "Antibody" }, relationships: Parameters<typeof names>[1] = { Antibody_target: ["Target", "Antibody", "Marker"], target: ["Target"] };
  const backwards = <T>(object: Record<string, T>) => Object.fromEntries(Object.entries(object).reverse());
  const records: Draft = { id: "a", role: "records", requires: ["terms"], items: { m: { label: "M", type: "marker" }, n: { label: "N" } }, facts: [["m", "target", "n"], ["n", "Antibody_target", "m"]], values: [["m", "target", "text"]] };
  const [one, two, three] = [names(classes, relationships), names(backwards(classes), backwards(relationships)), names(classes, relationships, [], [records])];
  const all = ({ type, field }: typeof one) => [...Object.keys(classes).map(type), ...Object.keys(relationships).flatMap(id => (["out", "in"] as const).flatMap(way => [field(id, way), field(id, way, "Antibody"), field(id, way, "Marker")]))];
  expect(all(two)).toEqual(all(one));
  expect(all(three)).toEqual(all(one));
});
