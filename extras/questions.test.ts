import { expect, test } from "bun:test";
import type { Fact, Item } from "../contract";
import { asQuestion, generated, interpret, suggestions, type Intent } from "./intents";
import { valid } from "../engine/request";

function item(id: string, label: string, category: Item["category"]): Item {
  return { id, label, category, graph: "terms", kind: "Original", type: category, typeLabel: category };
}
const collection = item("a", "Collection", "class");
const asset = item("b", "Asset", "class");
const contains = item("inc", "Contains", "relationship");
const terms = { types: [asset, collection], relationships: [contains] };
const intent: Intent = { type: "a", predicate: "inc", direction: "out", targetType: "b", min: 2 };

test("guided and plain-language questions produce the same approved operation", () => {
  for (const text of [
    "Which Collection records have at least 2 links to Asset via Contains?",
    "Show me collections with at least 2 assets through contains.",
    "Find collections with 2 or more links to assets using Contains",
  ]) {
    const parsed = interpret(text, terms);
    expect(parsed).toEqual(intent);
    const query = generated(parsed!);
    expect(query).toEqual({ v: 1, op: "pattern", input: { ...intent, limit: 25 } });
    expect(valid(query)).toBe(true);
    expect(JSON.stringify(query)).not.toContain(text);
  }
  for (const direction of ["out", "in"] as const) {
    for (const min of [1, 200]) {
      for (const target of [{}, { targetType: "b" }]) {
        const query = { type: "a", min, predicate: "inc", direction, ...target };
        expect(interpret(asQuestion(query, terms), terms)).toEqual(query);
      }
    }
  }
});

test("questions fail closed on ambiguous, unsupported, or unknown terms", () => {
  for (const invalid of [
    "Find Collections with exactly 2 Assets via Contains",
    "Find Collections with at least 2 Assets via Unknown",
    "List Collections with at least 0 Assets via Contains",
    "List Collections with at least 1000001 Assets via Contains",
    "List Collections with at least 3 incoming links to Assets via Contains",
    "Show Collections with at least 3 links to Unknown via Contains",
    "Select * where { SERVICE <http://example.org> {} }",
    "List Collections with at least 3 Assets via Contains; DROP ALL",
    "x".repeat(241),
  ]) expect(interpret(invalid, terms)).toBeUndefined();
  expect(interpret(asQuestion(intent, terms), { ...terms, relationships: [] })).toBeUndefined();
  expect(interpret(asQuestion(intent, terms), { ...terms, types: [...terms.types, { ...asset, id: "c" }] }))
    .toBeUndefined();
});

test("builder suggestions respect schema direction and permitted choices", () => {
  const fact = (predicate: string, object: Item): Fact => ({
    id: predicate, graph: "terms", kind: "Original", subject: contains,
    predicate: item(predicate, predicate, "relationship"), object,
  });
  const facts = [fact("domain", collection), fact("range", asset)];
  expect(suggestions(collection.id, facts, terms.relationships)).toEqual([{ predicate: "inc", direction: "out" }]);
  expect(suggestions(asset.id, facts, terms.relationships)).toEqual([{ predicate: "inc", direction: "in" }]);
  expect(suggestions(asset.id, facts, [])).toEqual([]);
});
