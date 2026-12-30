import { expect, test } from "bun:test";
import type { Graph, Item } from "../contract/explorer";
import { cell, contentsAsJson, linksAsCsv } from "./export";
import type { Contents } from "./workspace";

test("a label can't become a formula or break a row", () => {
  expect(["=1+1", "+1", "-1", "@SUM(A1)", "\tx"].map(cell)).toEqual(["'=1+1", "'+1", "'-1", "'@SUM(A1)", "'\tx"]);
  expect(cell("a,b")).toBe("\"a,b\"");
  expect(cell("say \"hi\"\n")).toBe("\"say \"\"hi\"\"\n\"");
  expect(cell("Receptor 008")).toBe("Receptor 008");
});

test("each exported link says where it comes from, and an incomplete export says so", () => {
  const item = (id: string): Item => ({ id, label: id.toUpperCase(), category: "entity", typeLabel: "Record", graph: "a" });
  const contents: Contents = {
    items: [item("x"), item("y")], more: [],
    facts: [{ id: "f", graph: "a", kind: "Calculated", subject: item("x"), predicate: { ...item("p"), category: "relationship" }, object: item("y") }],
  };
  const graphs = [{ id: "a", origin: "Set A", version: "2", releasedAt: "2030-01-01T00:00:00Z" } as Graph];
  expect(linksAsCsv(contents, graphs, "Not evidence.").split("\r\n")[1]).toBe("X,x,Record,P,Y,y,Record,Calculated,Set A,2,2030-01-01T00:00:00Z");
  expect(linksAsCsv(contents, graphs, "Not evidence.")).toContain("Not evidence.");
  // What was read from a live database has no version and was never released.
  expect(linksAsCsv(contents, [{ id: "a", origin: "Lab", version: "", releasedAt: "", live: true } as Graph]).split("\r\n")[1]).toEndWith(",Lab,live,");
  expect(JSON.parse(contentsAsJson(contents, graphs, "s"))).toMatchObject({ complete: true, snapshot: "s" });
  const more = [{ id: "more", expansion: { plan: { id: "x", predicate: "p", direction: "out" as const }, facts: [], shown: 1, next: "c" } }];
  expect(JSON.parse(contentsAsJson({ ...contents, more }, graphs))).toMatchObject({ complete: false, note: expect.any(String) });
});
