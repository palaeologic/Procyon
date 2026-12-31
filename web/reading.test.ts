import { describe, expect, test } from "bun:test";
import type { RelationshipTerm, Reply, Request } from "../contract/explorer";
import { open, STANDARD, twoAudiences } from "../engine/fixture";
import { Engine } from "../engine/index";
import { countInWords, toInput } from "./compare";
import { inWords, type Schema } from "./question";
import { examplesFor, read, type Confused, type Understood } from "./reading";

/** A laboratory and a textbook. Both have a class called Cell type, with links and attributes of its own. */
const LABELS: Record<string, string> = { Lab: "Cell type", Book: "Cell type" };
const label = (id: string) => LABELS[id] ?? id.replace(/_/g, " ");
const relationship = (name: string, from: string[], to: string[], holds?: RelationshipTerm["holds"], links = 9): RelationshipTerm => ({
  item: { id: `${from}.${name}`, label: name, category: "relationship", typeLabel: "Relationship", graph: "terms" }, from, to, broader: [], links: to.length ? links : 0, literal: !to.length, ...(holds ? { holds } : {}),
});
const schema: Schema = {
  classes: ["Antibody", "Book", "Lab", "Marker", "Molecule", "Mast_cell", "Sample", "T_cell", "Unused_cell"].map(id => ({
    item: { id, label: label(id), category: "class", typeLabel: "Class", graph: "terms" }, broader: id === "T_cell" ? ["Book"] : [], records: id === "Unused_cell" ? 0 : 10,
  })),
  relationships: [
    relationship("Expresses", ["Book"], ["Molecule"], undefined, 35), relationship("Markers", ["Lab"], ["Marker"], undefined, 20), relationship("Cell type", ["Sample"], ["Lab"], undefined, 10),
    relationship("Target", ["Antibody"], ["Marker"], undefined, 7), relationship("Concentration in mg/ml", ["Antibody"], [], "numbers"), relationship("Isotype", ["Antibody"], [], "text"),
    relationship("Cells in millions", ["Sample"], [], "numbers"), relationship("Frozen at", ["Sample"], [], "dates"), relationship("Lineage", ["Lab"], [], "text"),
    relationship("Größe", ["Sample"], [], "text"), relationship("Name", ["Lab"], [], "text"), relationship("Name", ["Marker"], [], "text"),
  ],
  places: 0,
};
/** The same names, where the two classes say whose they are, as the page shows them. */
const told: Schema = { ...schema, classes: schema.classes.map(term => LABELS[term.item.id] ? { ...term, item: { ...term.item, label: `Cell type (${term.item.id})` } } : term) };
const sentence = ({ question, counting }: Understood, words = told) => counting ? countInWords({ question, counting }, words) : inWords(question, words);
const ask = (words: string) => read(words, schema, told);
const understood = (words: string) => sentence(ask(words) as Understood);
const confused = (words: string) => ask(words) as Confused;

describe("a word that isn't a name here", () => {
  test("is named, with the names it could be a part of, and is never replaced without asking", () => {
    expect(ask("Average concentration per isotype")).toEqual({
      problem: "“concentration” isn't a name here. Do you mean this one?",
      names: [{ name: "Concentration in mg/ml", about: "attribute of Antibody", words: "Average Concentration in mg/ml per isotype" }],
    });
    expect(understood("Average Concentration in mg/ml per isotype")).toBe("Average Concentration in mg/ml of Antibody records, for each Isotype.");
  });

  test("is quoted as it was written, and found whatever its case, number and accents", () => {
    for (const [words, said, name, then] of [
      ["Which antibodies have Concentrations from 2?", "Concentrations", "Concentration in mg/ml", "Which antibodies have Concentration in mg/ml from 2?"],
      ["Which samples were FROZEN after 2026-01-01?", "FROZEN", "Frozen at", "Which samples were Frozen at after 2026-01-01?"],
      ["samples with a Größ", "Größ", "Größe", "samples with a Größe"],
    ]) {
      expect(ask(words)).toEqual({ problem: `“${said}” isn't a name here. Do you mean this one?`, names: [{ name, about: expect.any(String), words: then }] });
      expect(ask(then)).toHaveProperty("question");
    }
  });

  test("leads to classes where a class has to stand, and to numbers where an average is asked for", () => {
    const names = (words: string) => confused(words).names!.map(({ name, about }) => `${name}: ${about}`);
    expect(names("How many cells per marker?")).toEqual(["Cell type: class", "T cell: class", "Mast cell: class"]);
    expect(names("Average cells per sample")).toEqual(["Cells in millions: attribute of Sample"]);
    expect(names("How many samples per cell?")).toEqual(["Cell type: class or link of Sample", "Cells in millions: attribute of Sample", "T cell: class", "Mast cell: class"]);
    // Things that share a name are one choice, and say whose they are. A class without records isn't offered.
    expect(names("samples with a nam")).toEqual(["Name: attribute of Cell type (Lab), Marker"]);
    expect(confused("How many unused?")).not.toHaveProperty("names");
  });

  test("is replaced where it stands, and not inside a name that was understood", () => {
    expect(confused("Which cell types have a cell link?").names!.map(({ words }) => words)).toContain("Which cell types have a T cell link?");
  });

  test("comes one at a time, and what fits nothing is said too", () => {
    expect(confused("How many white blood cells per marker?").problem).toBe("“cells” isn't a name here. Do you mean one of these?");
    expect(confused("How many white blood Cell type per marker?")).toEqual({ problem: expect.stringMatching(/^“white blood” isn't a name here\. Use the names of classes, links and attributes/) });
    expect(confused("samples with status is stored").problem).toStartWith("“status” isn't");
    // Nobody looks for a name in a value, or in words that surely are none.
    expect(confused("samples with exactly 2 cell types").problem).toStartWith("“exactly 2 Cell type” wasn't understood.");
    expect(confused("Average isotype of antibodies with isotype is unknown").problem).toStartWith("“Isotype” holds text");
    expect(confused("Average marker per sample").problem).toStartWith("“Marker” has no numbers of its own");
    expect(confused("").starts).toHaveLength(4);
  });

  test("that many names have is shown with the closest ones", () => {
    const many: Schema = { ...schema, classes: Array.from({ length: 2000 }, (_, i) => ({ ...schema.classes[0], item: { ...schema.classes[0].item, id: "c" + i, label: `Kind ${i} of cell` } })) };
    const { problem, names } = read("Which cells have a link?", many) as Confused;
    expect(problem).toBe("“cells” isn't a name here. It is a part of 2000 names. These are the closest:");
    expect(names).toHaveLength(8);
  });
});

describe("two classes of the same name", () => {
  test("are told apart by what is asked of them", () => {
    expect(understood("Which cell types have at least 2 expresses links?")).toBe("Cell type (Book) records with at least 2 Expresses links");
    expect(understood("cell types with a lineage")).toBe("Cell type (Lab) records where Lineage has a value");
    expect(understood("How many cell types per marker?")).toBe("Number of Cell type (Lab) records, for each Marker (Markers).");
    expect(understood("Which samples have a cell type?")).toBe("Sample records with a Cell type link to a Cell type (Lab)");
  });

  test("or else by the reader", () => {
    for (const [words, choices] of [
      ["Which cell types are there?", ["Cell type (Book) records", "Cell type (Lab) records"]],
      ["How many cell types?", ["Number of Cell type (Book) records.", "Number of Cell type (Lab) records."]],
    ] as const) {
      const { problem, choices: found } = confused(words);
      expect(problem).toEndWith("Which one do you mean?");
      expect(found!.map(one => sentence(one))).toEqual([...choices]);
    }
  });
});

test("asking where records are leads to the map, also after a question back", () => {
  expect(ask("Where are the samples?")).toEqual({ question: { type: "Sample", where: [] }, map: true });
  expect(confused("Where are all the cell types?").choices).toEqual([{ question: { type: "Book", where: [] }, map: true }, { question: { type: "Lab", where: [] }, map: true }]);
});

test("thousands of names don't hold up the page", () => {
  const many: Schema = { ...schema, classes: [...schema.classes, ...Array.from({ length: 5000 }, (_, i) => ({ ...schema.classes[0], item: { ...schema.classes[0].item, id: "c" + i, label: `Resting cell of kind ${i}` } }))] };
  const start = performance.now();
  expect(examplesFor(many).length).toBeGreaterThan(2);
  expect(performance.now() - start).toBeLessThan(500);
});

test("every example is understood at once, and has an answer", () => {
  expect(examplesFor(schema).map(({ words }) => words)).toEqual([
    "Which Cell type records have at least 4 Expresses links?", "Which Antibody records have no Target link?", "How many Cell type records per Marker?", "Average Concentration in mg/ml of Antibody records?",
  ]);
  for (const { words, names } of examplesFor(schema)) for (const name of names) expect(words).toContain(name);
  const engine = new Engine(open(twoAudiences(), STANDARD), "test");
  const answer = <K extends "schema" | "pattern" | "totals">(op: K, input: object) => (engine.answer({ v: 1, op, input } as Request) as Reply<K>).data!;
  const real = answer("schema", {}), examples = examplesFor(real);
  expect(examples.length).toBeGreaterThan(1);
  for (const { words } of examples) {
    const { question, counting } = read(words, real) as Understood;
    if (counting) expect([words, answer("totals", toInput({ question, counting }, real)).whole.records]).not.toEqual([words, 0]);
    else expect([words, answer("pattern", question).matches.length]).not.toEqual([words, 0]);
  }
});
