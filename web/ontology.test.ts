import { describe, expect, test } from "bun:test";
import type { ClassTerm, Item, RelationshipTerm } from "../contract/explorer";
import type { Origin } from "./data";
import { ALL, endsOf, FEW, marksOf, openAtFirst, pick, readOntology, rowsOf, search, tiesOf, wayTo } from "./ontology";

const item = (id: string, category: Item["category"], label = id): Item => ({ id, label, category, typeLabel: "", graph: "definitions" });
const term = (id: string, broader: string[] = [], records = 0, label = id): ClassTerm => ({ item: item(id, "class", label), broader, records });
const link = (id: string, from: string[] = [], to: string[] = [], broader: string[] = [], literal = false): RelationshipTerm => ({ item: item(id, "relationship"), from, to, broader, links: 0, literal });
const origin = (name: string, classes: Record<string, number>): Origin => ({ name, classes: Object.entries(classes).map(([id, count]) => ({ item: item(id, "class"), count })) });
const titles = (classes: ClassTerm[], origins: Origin[], relationships: RelationshipTerm[] = []) =>
  readOntology({ classes, relationships }, origins).sections.map(({ title, classes }) => [title, classes.map(({ item }) => item.id).join(" ")]);

describe("classes by source", () => {
  const lab = [term("Antibody"), term("LabCell", [], 0, "Cell"), term("Marker")], book = [term("Cell"), term("TCell", ["Cell"]), term("Molecule"), term("Receptor", ["Molecule"]), term("Organ")];

  test("each source has its own, also the broader ones that no record names", () => {
    expect(titles([...lab, ...book], [origin("Lab", { Antibody: 30, LabCell: 20, Marker: 30 }), origin("Textbook", { TCell: 5, Receptor: 8, Organ: 2 })]))
      .toEqual([["Lab", "Antibody LabCell Marker"], ["Textbook", "Cell TCell Molecule Receptor Organ"]]);
  });

  test("a large source doesn't take over what it only touches", () => {
    const large = origin("Lab", { Antibody: 3000, LabCell: 2000, Marker: 3000, Receptor: 300 });
    expect(titles([...lab, ...book], [large, origin("Textbook", { TCell: 5, Receptor: 8, Organ: 2 })])[1]).toEqual(["Textbook", "Cell TCell Molecule Receptor Organ"]);
  });

  test("sources with the same classes count as one, and one source needs no name", () => {
    const sites = ["Basel", "Porto", "Kyoto"].map((name, i) => origin(name, { Antibody: 10 + i, Marker: 12 - i }));
    expect(titles(lab, sites)).toEqual([[undefined, "Antibody LabCell Marker"]]);
    expect(titles(lab, sites.slice(0, 1))).toEqual([[undefined, "Antibody LabCell Marker"]]);
    expect(titles([...lab, ...book], [...sites, origin("Textbook", { TCell: 5, Receptor: 8 })])).toEqual([
      ["Basel and 2 more", "Antibody Marker"], ["Textbook", "Cell TCell Molecule Receptor"], ["Only in the definitions", "LabCell Organ"]]);
  });

  test("tables with one class each need no names either", () => {
    expect(titles(lab, [origin("antibodies", { Antibody: 3 }), origin("cells", { LabCell: 3 }), origin("markers", { Marker: 3 })])).toEqual([[undefined, "Antibody LabCell Marker"]]);
  });

  test("links go where their classes are, and those between anything stay apart", () => {
    const { sections, loose } = readOntology({ classes: [...lab, ...book], relationships: [link("target", ["Antibody"], ["Marker"]), link("binds", ["Molecule"]), link("blocks", [], [], ["binds"]), link("same")] },
      [origin("Lab", { Antibody: 3 }), origin("Textbook", { TCell: 5, Receptor: 8 })]);
    expect(sections.map(({ title, links }) => [title, ...links.map(({ item }) => item.id)])).toEqual([["Lab", "target"], ["Textbook", "binds", "blocks"], ["Only in the definitions"]]);
    expect(loose.map(({ item }) => item.id)).toEqual(["same"]);
  });
});

describe("the tree", () => {
  const read = (classes: ClassTerm[]) => readOntology({ classes, relationships: [] }, []);
  const lines = (classes: ClassTerm[], ...open: string[]) => { const ontology = read(classes); return rowsOf(ontology, ontology.sections[0].top, new Set(open)).map(({ term, level, open }) => "  ".repeat(level) + (open === undefined ? "" : open ? "- " : "+ ") + term.item.id); };
  const cells = [term("B", ["Lymphocyte"]), term("Blood", ["Cell"]), term("Cell"), term("Lymphocyte", ["Blood", "Small"]), term("Small", ["Cell"])];

  test("shows only what is open, and a class with two broader ones below both", () => {
    expect(lines(cells)).toEqual(["+ Cell"]);
    expect(lines(cells, "Cell", "Cell Blood", "Cell Blood Lymphocyte", "Cell Small")).toEqual(["- Cell", "  - Blood", "    - Lymphocyte", "      B", "  - Small", "    + Lymphocyte"]);
  });

  test("reaches classes that are kinds of each other, and ends there", () => {
    const circle = [term("A", ["C"]), term("B", ["A"]), term("C", ["B"]), term("Itself", ["Itself"]), term("Lost", ["Gone"])];
    expect(lines(circle, "A", "A B", "A B C")).toEqual(["Itself", "Lost", "- A", "  - B", "    C"]);
    for (const id of ["A", "B", "C", "Itself", "Lost"]) expect(wayTo(read(circle), id).at(-1)).toBe(id);
  });

  test("is open at first as far as there is room", () => {
    const rows = (most: number) => { const ontology = read(cells); return rowsOf(ontology, ontology.sections[0].top, openAtFirst(ontology, most)).length; };
    expect([1, 2, 3, 4, 5, 6, 7].map(rows)).toEqual([1, 1, 3, 3, 5, 5, 7]);
  });

  test("leads to a class from the top", () => {
    expect(wayTo(read(cells), "B")).toEqual(["Cell", "Blood", "Lymphocyte", "B"]);
  });
});

test("a search finds names whatever their case and accents, the closest first", () => {
  const terms = ["Lymphocyte T", "Naïve T cell", "Cytokine", "T cell", "T cell receptor", "Stem cell"].map(id => term(id));
  expect(search(terms, " t CELL").map(({ item }) => item.id)).toEqual(["T cell", "T cell receptor", "Naïve T cell"]);
  expect(search(terms, "naive").map(({ item }) => item.id)).toEqual(["Naïve T cell"]);
  expect(search(terms, "enzyme")).toEqual([]);
});

test("a link has the ends of a broader one if it has none of its own", () => {
  const relationships = [link("acts on", ["Molecule"], ["Cell"]), link("activates", [], [], ["acts on"]), link("wakes", [], ["TCell"], ["activates"]), link("round", [], [], ["round"])];
  const ontology = readOntology({ classes: [term("Molecule"), term("Cell"), term("TCell", ["Cell"])], relationships }, []);
  expect(relationships.map(one => endsOf(ontology, one))).toEqual([{ from: ["Molecule"], to: ["Cell"] }, { from: ["Molecule"], to: ["Cell"] }, { from: ["Molecule"], to: ["TCell"] }, { from: [], to: [] }]);
});

describe("what is drawn", () => {
  const kinds = Array.from({ length: 2000 }, (_, i) => term(`k${i}`, [i < 60 ? "top" : `k${i % 60}`], 2000 - i));
  const large = readOntology({ classes: [term("top", [], 2000), ...kinds, term("Site")], relationships: [link("found at", ["k5"], ["Site"])] }, []);

  test("is everything, as long as it can be read", () => {
    const small = readOntology({ classes: kinds.slice(0, ALL), relationships: [] }, []);
    expect(pick(small, "k1")).toEqual({ ids: new Set(small.classes.keys()), left: 0 });
  });

  test("is the classes with the most records when there are too many", () => {
    const { ids, left, around } = pick(large);
    expect([[...ids].slice(0, 3), ids.size, left, around]).toEqual([["top", "k0", "k1"], FEW, 0, undefined]);
  });

  test("always has what is selected and its neighbours, and says how many are left out", () => {
    const near = pick(large, "k5");
    expect([...near.ids].slice(0, 4)).toEqual(["k5", "top", "Site", "k65"]);
    expect([near.ids.size, near.left, near.around?.id]).toEqual([36, 0, "k5"]);
    expect(pick(large, "top")).toMatchObject({ left: 61 - FEW, around: { id: "top" } });
    expect([...pick(large, "found at").ids]).toEqual(["k5", "Site"]);
  });

  test("and the tree stay quick with 2,000 classes", () => {
    const start = performance.now(), ontology = readOntology({ classes: [...large.classes.values()], relationships: [] }, [origin("One", { k1: 5 }), origin("Two", { Site: 5 })]);
    const rows = rowsOf(ontology, ontology.sections[0].top, openAtFirst(ontology, 100));
    pick(ontology);
    search(ontology.classes.values(), "k1");
    expect(performance.now() - start).toBeLessThan(500);
    expect(rows).toHaveLength(61);
  });
});

describe("what is marked", () => {
  const relationships = [link("acts on", ["Molecule"], ["Cell"]), link("activates", [], [], ["acts on"]), link("grows into", ["Cell"], ["Cell"]), link("name", ["Cell"], [], [], true), link("same")];
  const ontology = readOntology({ classes: [term("Cell"), term("TCell", ["Cell", "Gone"]), term("Molecule"), term("Site")], relationships }, []);
  const ties = tiesOf(ontology, new Set(["Cell", "TCell", "Molecule", "Site"])), marks = (selected?: string) => { const found = marksOf(ontology, ties, selected); return found && [[...found.chosen], [...found.ids]]; };

  test("draws kinds and links between the classes that are there, and no attributes", () => {
    expect(ties.map(({ id }) => id)).toEqual(["TCell Cell", "acts on Molecule Cell", "grows into Cell Cell"]);
    expect(tiesOf(ontology, new Set(["TCell", "Molecule"]))).toEqual([]);
  });

  test("a class with its links and the classes at their ends", () => {
    expect(marks("Cell")).toEqual([["Cell"], ["Cell", "TCell Cell", "TCell", "acts on Molecule Cell", "Molecule", "grows into Cell Cell"]]);
    expect(marks("Site")).toEqual([["Site"], ["Site"]]);
  });

  test("a link in every place, or where the broader one is, or nothing", () => {
    expect(marks("acts on")).toEqual([["acts on Molecule Cell"], ["acts on Molecule Cell", "Molecule", "Cell"]]);
    expect(marks("activates")).toEqual(marks("acts on"));
    expect([marks("same"), marks("name"), marks("a rule"), marks()]).toEqual([undefined, undefined, undefined, undefined]);
  });
});
