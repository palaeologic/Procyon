import { describe, expect, test } from "bun:test";
import type { Grouping, RelationshipTerm } from "../contract/explorer";
import { valid } from "../engine/request";
import { countInWords, dateInWords, groupName, readCount, shortNumber, toInput, type Counted, type Counting } from "./compare";
import type { Schema } from "./question";

/** Samples from sites in countries, stained with antibodies. */
const term = (label: string, from: string[], to: string[] = [], holds?: RelationshipTerm["holds"], id = label.replace(/ /g, "_")): RelationshipTerm => ({
  item: { id, label, category: "relationship", typeLabel: "Relationship", graph: "terms" }, from, to, broader: [], links: to.length ? 9 : 0, literal: !to.length, ...(holds ? { holds } : {}),
});
const schema: Schema = {
  classes: ["Antibody", "Country", "Sample", "Site", "Staining", "Thing"].map(label => ({
    item: { id: label, label, category: "class", typeLabel: "Class", graph: "terms" }, broader: label === "Sample" ? ["Thing"] : [], records: 9,
  })),
  relationships: [
    term("Taken at", ["Sample"], ["Site"]), term("Lies in", ["Site"], ["Country"]), term("Of sample", ["Staining"], ["Sample"]), term("With antibody", ["Staining"], ["Antibody"]),
    term("Volume", ["Sample"], [], "numbers"), term("Taken on", ["Sample"], [], "dates"), term("Status", ["Sample"], [], "text"), term("Isotype", ["Antibody"], [], "text"),
    term("Dilution", ["Staining"], [], "numbers"), term("Name", ["Country"], [], "text", "Country_name"), term("Name", ["Antibody"], [], "text", "Antibody_name"), term("Seen by", [], ["Site"]),
  ],
  places: 0,
};
const read = (text: string) => {
  const reading = readCount(text, schema);
  return reading && "question" in reading ? { ...reading.question, ...reading.counting } : reading;
};
const out = (...predicates: string[]) => predicates.map(predicate => ({ predicate, direction: "out" as const }));
const site: Grouping = { by: "record", along: out("Taken_at") }, month: Grouping = { by: "value", predicate: "Taken_on", per: "month" };
const isotype: Grouping = { by: "value", predicate: "Isotype", along: out("With_antibody") };

describe("a question about numbers, in words", () => {
  test("counts records for each of something near them", () => {
    const wanted = { type: "Sample", where: [], measure: "records", by: [site] };
    for (const text of ["How many samples per site?", "number of Sample records for each site", "Samples by site", "Count samples per the site", "How many samples are there in each site?",
      "How many samples does each site have?", "Show me the number of samples per site"]) expect(read(text)).toEqual(wanted as never);
    expect(read("How many samples per site and month?")).toEqual({ ...wanted, by: [site, month] } as never);
    expect(read("samples per year of taken on, and by class")).toEqual({ ...wanted, by: [{ ...month, per: "year" }, { by: "class" }] } as never);
    expect(read("How many samples per country?")).toEqual({ ...wanted, by: [{ by: "record", along: out("Taken_at", "Lies_in") }] } as never);
    expect(read("How many sites have a country?")).toEqual({ type: "Site", where: [{ predicate: "Lies_in", direction: "out", type: "Country" }], measure: "records", by: [] } as never);
  });

  test("counts records whose class has the name of a link", () => {
    const named: Schema = { ...schema, relationships: [...schema.relationships, term("Antibodies", ["Site"], ["Antibody"])] };
    for (const text of ["How many antibodies per site?", "How many antibodies does each site have?", "Antibodies by site"]) {
      expect(readCount(text, named)).toEqual({ question: { type: "Antibody", where: [] }, counting: { measure: "records", by: [{ by: "record", along: [{ predicate: "Antibodies", direction: "in" }] }] } });
    }
  });

  test("adds up and compares an attribute, and finds out whose it is", () => {
    expect(read("Average dilution per isotype")).toEqual({ type: "Staining", where: [], measure: "average", of: "Dilution", by: [isotype] } as never);
    expect(read("What is the total volume of samples?")).toEqual({ type: "Sample", where: [], measure: "sum", of: "Volume", by: [] } as never);
    expect(read("largest volume of samples with status is stored for each site")).toEqual({ type: "Sample", where: [{ predicate: "Status", test: "is", value: "stored" }], measure: "largest", of: "Volume", by: [site] } as never);
    expect(read("earliest taken on per site")).toMatchObject({ measure: "smallest", of: "Taken_on" });
    expect(read("average dilution per name of the antibody")).toMatchObject({ by: [{ by: "value", predicate: "Antibody_name", along: out("With_antibody") }] });
  });

  test("leaves everything else to the reader of questions", () => {
    for (const text of ["Which samples have a site?", "samples with volume from 3", "", "hello"]) expect(readCount(text, schema)).toBeUndefined();
  });

  test("never picks one of several things that fit equally well", () => {
    const twice: Schema = { ...schema, relationships: [...schema.relationships, term("Stored at", ["Sample"], ["Site"]), term("Checked on", ["Sample"], [], "dates")] };
    const choices = (text: string) => {
      const reading = readCount(text, twice);
      return reading && "choices" in reading ? reading.choices!.map(choice => countInWords(choice, twice)) : reading;
    };
    expect(choices("How many samples per site?")).toEqual(["Number of Sample records, for each Site (Taken at).", "Number of Sample records, for each Site (Stored at)."]);
    expect(choices("How many samples per month?")).toEqual(["Number of Sample records, for each month of Taken on.", "Number of Sample records, for each month of Checked on."]);
  });

  test("says what it can't do and why", () => {
    const problem = (text: string) => (read(text) as { problem: string }).problem;
    expect(problem("Average isotype per site")).toBe("“Isotype” holds text, so there is no average of it.");
    expect(problem("Average taken on of samples")).toBe("“Taken on” holds dates, so there is no average of it.");
    expect(problem("Average dilution of samples")).toBe("“Dilution” isn't an attribute of Sample records.");
    expect(problem("How many unicorns per month?")).toStartWith("Start with the class");
    expect(problem("How many antibodies per month?")).toBe("Antibody records have no date of their own. Say which one, for example “per month of …”.");
    expect(problem("How many countries per isotype")).toBe("Nothing near Country records fits “Isotype”.");
    expect(problem("How many per site?")).toStartWith("Say which records to count");
    // The link that could join anything leads nowhere for sure.
    expect(problem("How many Antibody records per volume of the site")).toBe("Nothing near Antibody records fits “Volume”.");
  });
});

test("the sentence says exactly what is counted, and by which links", () => {
  const words = (counting: Partial<Counting>, type = "Sample") => countInWords({ question: { type, where: [] }, counting: { measure: "records", by: [], ...counting } }, schema);
  expect(words({})).toBe("Number of Sample records.");
  expect(words({ by: [site, month] })).toBe("Number of Sample records, for each Site (Taken at) and each month of Taken on.");
  expect(words({ measure: "average", of: "Dilution", by: [isotype] }, "Staining")).toBe("Average Dilution of Staining records, for each Isotype of the Antibody (With antibody).");
  expect(words({ measure: "sum", of: "Volume", by: [{ by: "record", along: out("Taken_at", "Lies_in") }], keep: { measure: "records", test: "from", value: "5" } }))
    .toBe("Sum of Volume of Sample records, for each Country (Taken at, then Lies in). Only groups with at least 5 records.");
  expect(words({ measure: "largest", of: "Taken_on", by: [{ by: "class" }], keep: { measure: "largest", test: "to", value: "2026-05-01" } }))
    .toBe("Latest Taken on of Sample records, for each class. Only groups with at most 2026-05-01 as their latest.");
  expect(groupName({ by: "class", along: out("Taken_at") }, schema, { type: "Sample", where: [] })).toBe("Class of the Site");
});

test("what is counted becomes a valid request, in the order that reads best", () => {
  const ask = (counting: Partial<Counting>) => toInput({ question: { type: "Sample", where: [] }, counting: { measure: "records", by: [], ...counting } }, schema);
  expect(ask({ by: [site] })).toEqual({ type: "Sample", where: [], by: [site], order: "records", down: true });
  expect(ask({ by: [month] })).toEqual({ type: "Sample", where: [], by: [month] });
  expect(ask({ by: [site, month] })).toEqual({ type: "Sample", where: [], by: [site, month] });
  expect(ask({ by: [month], order: "average", measure: "average", of: "Volume" })).toEqual({ type: "Sample", where: [], by: [month], of: "Volume", order: "average" });
  // A number that isn't there yet leaves nothing out.
  expect(ask({ keep: { measure: "records", test: "from", value: "" } })).toEqual({ type: "Sample", where: [], by: [] });
  for (const text of ["How many samples per site and month?", "Average dilution per isotype", "Total volume of samples"]) {
    expect(valid({ v: 1, op: "totals", input: toInput(readCount(text, schema) as Counted, schema) })).toBe(true);
  }
});

test("numbers and dates are easy to read", () => {
  expect(["0.3", "3.5125", "2.33333333333", "1234567.891", "-80", "0.0000123", "18014398509481986"].map(shortNumber))
    .toEqual(["0.3", "3.5125", "2.3333", "1,234,567.89", "-80", "1.23E-5", "1.8014E16"]);
  expect(["2026", "2026-02", "2026-02-09", "2026-02-09T08:30:00Z", "last week", "2026-99"].map(dateInWords))
    .toEqual(["2026", "February 2026", "9 February 2026", "9 February 2026, 08:30", "last week", "2026-99"]);
});
