import { describe, expect, test } from "bun:test";
import { paint, type Paint } from "./paint";

type Written = Parameters<typeof paint>[1];
const LANGUAGES: Written[] = ["sparql", "graphql", "ttl", "json"];
const text = (query: string, language: Written) => paint(query, language).map(line => line.map(([part]) => part).join("")).join("\n");
/** Everything in one colour, in order. */
const all = (query: string, language: Written, wanted: Paint) => paint(query, language).flat().filter(([, paint]) => paint === wanted).map(([part]) => part);

const SPARQL = `PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
# Names with a "text" and a ?variable in this comment
SELECT DISTINCT ?name (COUNT(?x1) AS $n) {
  ?x1 a :T.cell ; rdfs:label ?name ; :depth/ex:über.größe 1.5e-3, 42 .
  FILTER(?name != "a \\"b\\" # ?c" && lang(?name) = 'en' || ?n<3)
  VALUES ?y { "x"@en-GB """two
lines ?z""" }
}`;

describe("SPARQL", () => {
  test("has a colour for each kind of word", () => {
    expect(all(SPARQL, "sparql", "keyword")).toEqual(["PREFIX", "SELECT", "DISTINCT", "COUNT", "AS", "a", "FILTER", "lang", "VALUES"]);
    expect(all(SPARQL, "sparql", "name")).toEqual(["rdfs:", "<http://www.w3.org/2000/01/rdf-schema#>", ":T.cell", "rdfs:label", ":depth", "ex:über.größe", "@en-GB"]);
    expect(all(SPARQL, "sparql", "variable")).toEqual(["?name", "?x1", "$n", "?x1", "?name", "?name", "?name", "?n", "?y"]);
    expect(all(SPARQL, "sparql", "number")).toEqual(["1.5e-3", "42", "3"]);
    expect(all(SPARQL, "sparql", "comment")).toEqual(['# Names with a "text" and a ?variable in this comment']);
    expect(all(SPARQL, "sparql", "text")).toEqual(['"a \\"b\\" # ?c"', "'en'", '"x"', '"""two', 'lines ?z"""']);
  });

  test("leaves a word plain that the language doesn't have, so a slip stands out", () => {
    expect(all("SELCT ?x WHERE { ?x a ?y } LIMT 3", "sparql", "keyword")).toEqual(["WHERE", "a"]);
    // The full stop after a name ends the statement.
    expect(all("{ ?x rdfs:label. }", "sparql", "name")).toEqual(["rdfs:label"]);
  });
});

test("GraphQL has a colour for each kind of word", () => {
  const query = `query Some($first: Int = 5) { # why "this"?
  cells: targets(first: $first, where: { name: { is: "a #b" }, size: { from: -1.5 } }) @include(if: true) {
    records { id query ... on Allele { label } }
  }
}`;
  expect(all(query, "graphql", "keyword")).toEqual(["query", "true", "query", "on"]);
  expect(all(query, "graphql", "name")).toEqual(["cells", "first", "where", "name", "is", "size", "from", "if", "Allele"]);
  expect(all(query, "graphql", "variable")).toEqual(["$first", "$first", "@include"]);
  expect(all(query, "graphql", "number")).toEqual(["5", "1.5"]);
  expect(all(query, "graphql", "text")).toEqual(['"a #b"']);
  expect(all(query, "graphql", "comment")).toEqual(['# why "this"?']);
});

test("an answer has colours too, and what is written in it can't be mistaken for its shape", () => {
  const json = JSON.stringify({ id: "a", label: 'says "id": 5', size: [-1.5, null] }, null, 2);
  expect(all(json, "json", "name")).toEqual(['"id"', '"label"', '"size"']);
  expect(all(json, "json", "text")).toEqual(['"a"', '"says \\"id\\": 5"']);
  expect([...all(json, "json", "number"), ...all(json, "json", "keyword")]).toEqual(["1.5", "null"]);
  expect(all('<urn:a> a <urn:b> ; :name "c <urn:d>"@en .', "ttl", "name")).toEqual(["<urn:a>", "<urn:b>", ":name", "@en"]);
});

test("never adds, drops or moves a character, and has as many lines as the text", () => {
  const strange = ["", "\n", "\n\n a\n", "\"never closed\nnext", "'''never\nclosed", "<not an address\n?", "a < b > c", "\\", "?", "$ @ : ::", "名前 ?名前 \"é\u0301\" 🙂 # 🙂\n🙂:🙂", "\t{\t}\t", SPARQL];
  for (const language of LANGUAGES) for (const query of strange) {
    expect(text(query, language)).toBe(query);
    expect(paint(query, language)).toHaveLength(query.split("\n").length);
  }
});

test("is quick with the longest query there can be, however odd", () => {
  for (const piece of [SPARQL + "\n", "\"\"\"", "<", "\"\\", "a:", "word ", "((", "\n", " ".repeat(500) + "x"]) {
    const query = piece.repeat(Math.ceil(64 * 1024 / piece.length)), start = performance.now();
    for (const language of LANGUAGES) paint(query, language);
    expect(performance.now() - start).toBeLessThan(500);
  }
});
