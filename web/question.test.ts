import { describe, expect, test } from "bun:test";
import type { Reply } from "../contract/explorer";
import { valid } from "../engine/request";
import { Engine } from "../engine/index";
import { open, STANDARD, twoAudiences } from "../engine/fixture";
import { attributes, interpret, inWords, options, type Question, type Schema } from "./question";

const engine = new Engine(open(twoAudiences(), STANDARD), "test");
const schema = (engine.answer({ v: 1, op: "schema", input: {} }) as Reply<"schema">).data!;
const read = (text: string) => {
  const reading = interpret(text, schema);
  return "question" in reading ? reading.question : reading;
};
const recorded = { predicate: "recorded", direction: "out" } as const;

describe("a question in words", () => {
  test("becomes a typed one, however it is put", () => {
    const wanted: Question = { type: "Target", where: [{ ...recorded, count: 2 }] };
    for (const text of ["Which targets have at least 2 recorded links?", "find Target records with 2 or more Recorded link links",
      "Show me all targets that have more than 1 recorded link", "TARGETS WITH AT LEAST 2 RECORDED LINKS"]) expect(read(text)).toEqual(wanted);
  });

  test("finds a class by the plural of its name", () => {
    for (const [name, several] of [["Antibody", "antibodies"], ["Assay", "assays"], ["Analysis", "analyses"], ["Virus", "viruses"], ["Class", "classes"]]) {
      const named: Schema = { ...schema, classes: schema.classes.map(term => term.item.id === "Target" ? { ...term, item: { ...term.item, label: name } } : term) };
      for (const one of [name, several]) expect(interpret(`Which ${one} have no recorded link?`, named)).toEqual({ question: { type: "Target", where: [{ ...recorded, count: "none" }] } });
    }
  });

  test("means the attribute or link of the class it is about when others have one of the same name", () => {
    const [target, receptor] = ["Target", "Receptor"].map(id => ({ from: [id] }));
    const like = (id: string, copy: string, more: object) => {
      const term = schema.relationships.find(({ item }) => item.id === id)!;
      return { ...term, item: { ...term.item, id: copy }, ...more };
    };
    const several: Schema = { ...schema, relationships: [
      ...schema.relationships.filter(({ item }) => item.id !== "status" && item.id !== "recorded"),
      like("status", "Receptor_status", receptor), like("status", "Target_status", target),
      like("recorded", "Receptor_recorded", receptor), like("recorded", "Target_recorded", target)] };
    expect(interpret("targets with status is recorded and at least 2 recorded links", several)).toEqual({ question: { type: "Target", where: [
      { predicate: "Target_status", test: "is", value: "recorded" }, { predicate: "Target_recorded", direction: "out", count: 2 }] } });
    expect(attributes(several, "Target").map(({ item }) => item.id)).not.toContain("Receptor_status");
    expect(attributes(several).map(({ item }) => item.id)).toContain("Receptor_status");
  });

  test("reads the same words as a class or as a link, by where they stand", () => {
    // A field called `receptors` becomes a link with the plural name of the class that it leads to.
    const named: Schema = { ...schema, relationships: schema.relationships.map(term => term.item.id === "recorded" ? { ...term, item: { ...term.item, label: "Receptors" } }
      : term.item.id === "associated" ? { ...term, from: ["Record"], to: ["Receptor"] } : term) };
    for (const [text, question] of [
      ["Which receptors are there?", { type: "Receptor", where: [] }],
      ["targets with at least 2 receptors", { type: "Target", where: [{ ...recorded, count: 2 }] }],
      // Such a link doesn't start from every record, so here only the class can be meant.
      ["Which records have no receptors?", { type: "Record", where: [{ predicate: "associated", direction: "out", type: "Receptor", count: "none" }] }],
    ] satisfies [string, Question][]) expect(interpret(text, named)).toEqual({ question });
  });

  test("can combine links, exclusions and values", () => {
    expect(read("Which targets have at least 2 recorded links to receptors, no association and status is recorded?")).toEqual({
      type: "Target", where: [{ ...recorded, type: "Receptor", count: 2 }, { predicate: "associated", direction: "out", count: "none" },
        { predicate: "status", test: "is", value: "recorded" }],
    });
    expect(read("targets with recorded on from 2026-12-01")).toEqual({ type: "Target", where: [{ predicate: "recordedOn", test: "from", value: "2026-12-01" }] });
    for (const text of ["targets without status", "targets with no status", "targets whose status has no value"]) {
      expect(read(text)).toEqual({ type: "Target", where: [{ predicate: "status", test: "absent" }] });
    }
    expect(read("targets with a status")).toEqual({ type: "Target", where: [{ predicate: "status", test: "present" }] });
    expect(read("targets with size is <5 <c0>")).toEqual({ type: "Target", where: [{ predicate: "size", test: "is", value: "<5 <c0>" }] });
    for (const text of ["list targets", "Which targets are there?", "What targets do we have?"]) expect(read(text)).toEqual({ type: "Target", where: [] });
  });

  test("uses the direction the definitions allow", () => {
    expect(read("receptors with a recorded link from a target")).toEqual({ type: "Receptor", where: [{ predicate: "recorded", direction: "in", type: "Target" }] });
    expect(read("receptors with a recorded link to a target")).toEqual({ problem: "Receptor records have no link called “Recorded link” like that. It leads from Target to Receptor." });
  });

  test("never picks a winner when several links fit, and says what would settle it", () => {
    // Two links could lead to a receptor, once the definitions say so for both.
    const open: Schema = { ...schema, relationships: schema.relationships.map(term => term.item.id === "associated" ? { ...term, from: ["Target"], to: ["Receptor"] } : term) };
    const status = { predicate: "status", test: "is" as const, value: "archived" };
    expect(interpret("Targets with at least 2 receptors, and status is archived", open)).toEqual({
      problem: "Several links fit “at least 2 Receptor”. Which one do you mean?",
      choices: ["associated", "recorded"].map(predicate => ({ type: "Target", where: [{ predicate, direction: "out", type: "Receptor", count: 2 }, status] })),
    });
    expect(interpret("Targets with a receptor and no receptor", open)).toEqual({ problem: "Several links fit “a Receptor”. Name the link you mean." });
    // A link that could join anything doesn't compete with one that is defined for these classes.
    expect(read("targets with at least 2 receptors")).toEqual({ type: "Target", where: [{ ...recorded, type: "Receptor", count: 2 }] });
    expect(read("targets with at least 2 receptors through recorded link")).toEqual({ type: "Target", where: [{ ...recorded, type: "Receptor", count: 2 }] });
  });

  test("the sentence that says what was understood can be read again", () => {
    for (const text of ["targets with at least 2 recorded links to receptors, no association and status is recorded", "receptors with a recorded link from a target", "targets where size is at least 3, and with a recorded link"]) {
      const question = read(text) as Question;
      expect(read(inWords(question, schema))).toEqual(question);
    }
  });

  test("says what it doesn't understand, and never sends the words themselves", () => {
    for (const text of ["", "hello", "which unicorns have links", "targets with exactly 2 recorded links", "targets with 0 or more recorded links",
      "SELECT * WHERE { ?s ?p ?o }", "targets with recorded link; drop table", "targets with size < 200", "targets with <c0>", "which <c9>"]) expect(read(text)).toHaveProperty("problem");
  });

  test("and back again means the same, and is always a valid request", () => {
    for (const question of [
      { type: "Target", where: [] }, { type: "Target", where: [{ ...recorded, count: 3 }] },
      { type: "Target", where: [{ ...recorded, type: "Receptor", count: 3 }, { predicate: "status", test: "absent" }] },
    ] satisfies Question[]) {
      expect(valid({ v: 1, op: "pattern", input: question })).toBe(true);
      expect(inWords(question, schema)).toStartWith("Target records");
    }
    expect(inWords({ type: "Target", where: [{ ...recorded, type: "Receptor", count: 3 }, { predicate: "associated", direction: "out", count: "none" },
      { predicate: "status", test: "is", value: "Recorded" }] }, schema))
      .toBe("Target records with at least 3 Recorded links to Receptor records, and no Association link, and where Status is “Recorded”");
    expect(inWords({ type: "Target", where: [{ predicate: "status", test: "absent" }, { predicate: "size", test: "from", value: "3" }, recorded] }, schema))
      .toBe("Target records where Status has no value, and Size is at least “3”, and with a Recorded link");
    expect(inWords({ type: "Target", where: [{ ...recorded, where: [{ predicate: "near", direction: "out", item: "x" }] }] }, schema, new Map([["x", "Receptor 7"]])))
      .toBe("Target records with a Recorded link with a Next to link to Receptor 7");
    expect(inWords({ type: "Target", where: [{ predicate: "associated", direction: "out", type: "Receptor" }] }, schema)).toBe("Target records with an Association link to a Receptor");
  });
});

test("the builder offers only links that can start from or lead to the class", () => {
  const names = (type: string) => options(schema, type).map(({ term, direction }) => `${direction} ${term.item.id}`);
  expect(names("Target")).toContain("out recorded");
  expect(names("Target")).not.toContain("in recorded");
  expect(names("Receptor")).toContain("in recorded");
  expect(names("Target").some(name => name.includes("status"))).toBe(false);
});
