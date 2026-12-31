import { describe, expect, test } from "bun:test";
import { LIMITS, type Condition, type Inputs, type Op, type Reply } from "../contract/explorer.ts";
import type { GraphFile } from "../contract/release.ts";
import { Engine } from "./index.ts";
import { build, EXTENDED, history, open, publish, severalSources, STANDARD, twoAudiences, type Draft, type Fixture } from "./fixture.ts";
import { shortestPaths } from "./path.ts";
import { Budget, Run } from "./run.ts";
import { digest } from "./digest.ts";

const engine = new Engine(open(twoAudiences(), EXTENDED), "secret");
const narrow = new Engine(open(twoAudiences(), STANDARD), "secret");

function ask<K extends Op>(op: K, input: Inputs[K], on = engine): Reply<K> {
  return on.answer({ v: 1, op, input }) as Reply<K>;
}
const data = <K extends Op>(reply: Reply<K>) => {
  if (!reply.data) throw new Error("No data: " + reply.reason);
  return reply.data;
};
const names = (items: { label: string }[]) => items.map(item => item.label);
const recorded = { id: "t1", predicate: "recorded", direction: "out" } as const;

describe("search", () => {
  test("ranks whole names, then starts, then words, and sorts numbers by size", () => {
    expect(names(data(ask("search", { text: "receptor", category: "entity" })).items))
      .toEqual(["Receptor 1", "Receptor 2", "Receptor 10", "Receptor 99"]);
    expect(names(data(ask("search", { text: "receptor 1" })).items)).toEqual(["Receptor 1", "Receptor 10"]);
    expect(names(data(ask("search", { text: "unclass" })).items)).toEqual(["Émile–Unclassified"]);
  });

  test("ignores case, accents and dash styles, and finds codes and identifiers", () => {
    for (const text of ["emile-unc", "ÉMILE—UNC", "  émile-unc "]) expect(ask("search", { text }).total).toBe(1);
    expect(names(data(ask("search", { text: "t-001" })).items)).toEqual(["Target 1"]);
    expect(names(data(ask("search", { text: "r10" })).items)).toEqual(["Receptor 10"]);
  });

  test("finds records by their other names too, but only by those a reader may see", () => {
    const release = twoAudiences(drafts => {
      drafts[0].items!.skos_altLabel = { label: "Also called", category: "relationship" };
      drafts[1].values!.push(["r2", "skos_altLabel", "Target binder", "", "en"]);
      drafts[3].values!.push(["r2", "skos_altLabel", "Internal nickname"]);
    });
    const [standard, extended] = [STANDARD, EXTENDED].map(graphs => new Engine(open(release, graphs), "secret"));
    const found = data(ask("search", { text: "target", category: "entity" }, standard));
    expect(names(found.items)).toEqual(["Target 1", "Target 2", "Receptor 2"]);
    expect(found.also).toEqual({ r2: "Target binder" });
    expect(names(data(ask("search", { text: "nickname" }, extended)).items)).toEqual(["Receptor 2"]);
    expect(ask("search", { text: "nickname" }, standard).total).toBe(0);
  });

  test("lists records first when there is nothing to look for", () => {
    const kinds = data(ask("search", { text: "", limit: 100 })).items.map(item => item.category);
    expect(kinds.filter((kind, i) => kind !== kinds[i - 1])).toEqual(["entity", "class", "relationship", "rule"]);
  });

  test("treats any punctuation as plain text, not as a query", () => {
    for (const text of ["A*02:01", "* { ?s ?p ?o }", "\"', OR 1=1 --", "<script>"]) {
      expect(ask("search", { text })).toMatchObject({ total: 0, complete: true });
    }
  });

  test("a class finds its narrower classes, and counts every class before that filter", () => {
    const reply = data(ask("search", { text: "", type: "Record" }));
    expect(reply.items).toHaveLength(6);
    expect(reply.types.map(({ item, count }) => [item.id, count])).toEqual([["Receptor", 4], ["Target", 2]]);
    expect(data(ask("search", { text: "", type: "Target" })).types).toHaveLength(2);
    expect(ask("search", { text: "", origin: "Origin of b" }).total).toBe(3);
    expect(ask("search", { text: "", category: "relationship", type: "Target" }).total).toBe(0);
  });
});

describe("exploring", () => {
  test("counts and expansion agree, and count a neighbour once however much evidence there is", () => {
    const groups = data(ask("relationshipCounts", { id: "t1" })).groups;
    expect(groups.map(g => [g.predicate.id, g.direction, g.count, g.kinds])).toEqual([
      ["associated", "out", 3, ["Calculated"]], ["recorded", "out", 4, ["Original"]],
    ]);
    for (const { predicate, direction, count } of groups) {
      expect(ask("expand", { id: "t1", predicate: predicate.id, direction }).total).toBe(count);
    }
    const edges = data(ask("expand", recorded)).edges;
    // Receptor 2 is recorded in both sets: two facts, one neighbour.
    expect(edges.map(edge => edge.id)).toEqual([
      "a/t1/recorded/r1", "a/t1/recorded/r2", "b/t1/recorded/r2", "a/t1/recorded/r10", "b/t1/recorded/secret",
    ]);
  });

  test("counts name the class of the neighbours when all of them share it", () => {
    const kinds = (id: string) => Object.fromEntries(data(ask("relationshipCounts", { id })).groups.map(({ predicate, direction, type }) => [`${predicate.id} ${direction}`, type?.id]));
    expect(kinds("r2")).toEqual({ "recorded in": "Target", "associated in": "Target" });
    expect(kinds("r10")).toMatchObject({ "near out": undefined, "recorded in": "Target" });
  });

  test("the same filters give the same answer for counts and expansion", () => {
    for (const filters of [{ origin: "Origin of b" }, { type: "Receptor" }, { type: "Record" }, { type: "Target" },
      { kind: "Calculated" as const }, { origin: "Nowhere" }, { type: "Nothing" }]) {
      const group = data(ask("relationshipCounts", { id: "t1", ...filters })).groups.find(g => g.predicate.id === "recorded");
      expect(ask("expand", { ...recorded, ...filters }).total).toBe(group?.count ?? 0);
    }
  });

  test("a record's class is shown as its class, not as a connection", () => {
    expect(JSON.stringify(data(ask("relationshipCounts", { id: "r1" })))).not.toContain("rdf_type");
    expect(data(ask("describe", { id: "t1" })).types.map(fact => fact.id)).toEqual(["a/t1/rdf_type/Target"]);
  });

  test("describe pages over classes, notes and attributes without losing any", () => {
    const whole = data(ask("describe", { id: "t1" }));
    expect(whole.attributes.map(({ object }) => object)).toEqual([
      { value: "2026-12-30", datatype: "date" }, { value: "12", datatype: "integer" }, { value: "Recorded" }, { value: "Hidden status" },
    ]);
    const parts = [];
    for (let cursor: string | undefined, more = true; more;) {
      const reply = ask("describe", { id: "t1", limit: 2, cursor });
      parts.push(data(reply));
      more = !reply.complete;
      cursor = reply.next;
    }
    expect(parts.flatMap(part => part.types)).toEqual(whole.types);
    expect(parts.flatMap(part => part.attributes)).toEqual(whole.attributes);
    expect(data(ask("describe", { id: "t2" })).notes).toEqual([
      { graph: "a", reason: "missing", text: "No allele is recorded for this target." },
    ]);
  });
});

describe("a record with several classes", () => {
  const kind = (label: string) => ({ label, category: "class" as const }), link = (label: string) => ({ label, category: "relationship" as const });
  // x is recorded as a T cell, and two rules find that it is a helper cell and a memory cell. "Aide" means helper cell.
  const cells = new Engine(open(build([
    { id: "terms", role: "ontology", items: {
      Cell: kind("Cell"), TCell: kind("T cell"), Helper: kind("Helper T cell"), Aide: kind("Aide"), Memory: kind("Memory cell"), BCell: kind("B cell"),
      rdf_type: link("Type"), rdfs_subClassOf: link("Kind of"), owl_equivalentClass: link("Means the same as"), expresses: link("Expresses"),
      owl_TransitiveProperty: kind("Transitive relationship"), rule_own: { label: "Own", category: "rule" } },
      facts: [["TCell", "rdfs_subClassOf", "Cell"], ["BCell", "rdfs_subClassOf", "Cell"], ["Memory", "rdfs_subClassOf", "Cell"], ["Helper", "rdfs_subClassOf", "TCell"],
        ["Helper", "owl_equivalentClass", "Aide"], ["expresses", "rdf_type", "owl_TransitiveProperty"]] },
    { id: "a", role: "records", requires: ["terms"], entry: { audience: "x" },
      items: { x: { label: "X", type: "TCell" }, y: { label: "Y", type: "TCell" }, z: { label: "Z", type: "BCell" } },
      facts: [["x", "rdf_type", "TCell"], ["y", "rdf_type", "TCell"], ["z", "rdf_type", "BCell"], ["z", "expresses", "x"]] },
    { id: "ac", role: "conclusions", requires: ["a", "terms"], entry: { audience: "x" },
      facts: [["x", "rdf_type", "Cell"], ["x", "rdf_type", "Helper"], ["x", "rdf_type", "Memory"]],
      proofs: [["rule_own", [["x", "rdf_type", "TCell"]], []], ["rule_own", [["x", "rdf_type", "TCell"]], []], ["rule_own", [["x", "rdf_type", "TCell"]], []]] },
  ]), ["terms", "a", "ac"]), "secret");

  test("shows the narrowest one, also when a rule found it", () => {
    expect(data(ask("describe", { id: "x" }, cells)).item).toMatchObject({ type: "Helper", typeCalculated: true });
    expect(data(ask("describe", { id: "y" }, cells)).item).toEqual({ id: "y", label: "Y", category: "entity", type: "TCell", typeLabel: "T cell", graph: "a" });
  });

  test("is found, counted and asked about under each of them", () => {
    for (const [type, records] of [["Cell", ["x", "y", "z"]], ["TCell", ["x", "y"]], ["Helper", ["x"]], ["Aide", ["x"]], ["Memory", ["x"]], ["BCell", ["z"]]] as const) {
      expect(data(ask("search", { text: "", type }, cells)).items.map(({ id }) => id)).toEqual([...records]);
      expect(data(ask("schema", {}, cells)).classes.find(({ item }) => item.id === type)?.records).toBe(records.length);
      expect(ask("pattern", { type, where: [] }, cells).total).toBe(records.length);
      expect(ask("expand", { id: "z", predicate: "expresses", direction: "out", type }, cells).total).toBe(records.includes("x" as never) ? 1 : 0);
    }
    expect(data(ask("search", { text: "x" }, cells)).types.map(({ item, count }) => [item.id, count])).toEqual([["Helper", 1], ["Memory", 1]]);
  });

  test("never makes a class of what an ontology says about a relationship", () => {
    expect(data(ask("schema", {}, cells)).classes.map(({ item }) => item.id)).not.toContain("owl_TransitiveProperty");
    expect(data(ask("catalog", {}, cells)).types.map(({ item }) => item.id)).not.toContain("owl_TransitiveProperty");
  });
});

describe("explanations", () => {
  test("list original facts in order, with a fingerprint anyone can recompute", () => {
    const { conclusion, proof } = data(ask("explain", { id: "a-calculated/t1/associated/r1" }));
    expect(conclusion.kind).toBe("Calculated");
    expect(proof.premises.map(({ id, kind }) => [id, kind])).toEqual([
      ["a/t1/recorded/r1", "Original"], ["terms/recorded/rdfs_subPropertyOf/associated", "Original"],
    ]);
    expect(proof.fingerprint).toBe(digest([
      "procyon-proof 1", "reasoner 1.0", "mapping 1.0", "rule rule_subproperty", "conclusion t1 associated r1",
      "premise a@1 t1 recorded r1", "premise terms@1 recorded rdfs_subPropertyOf associated",
    ].join("\n")));
  });

  test("lead from a conclusion to the ones it rests on, and to attributes", () => {
    const stepwise = new Engine(open(twoAudiences(drafts => {
      drafts[0].items!.rule_own = { label: "Own rule", category: "rule" };
      drafts[2].facts!.push(["r1", "near", "r2"], ["r2", "near", "r1"]);
      drafts[2].proofs!.push(["rule_own", [["t1", "associated", "r1"], ["t1", "size", "12"], ["t1", "associated", "r2"]], [], 3], ["rule_own", [], []]);
    }), STANDARD), "secret");
    const { proof } = data(ask("explain", { id: "a-calculated/r1/near/r2" }, stepwise));
    expect(proof.premises.map(({ id, kind }) => [id.replace(/~.*/, "~"), kind])).toEqual([
      ["a-calculated/t1/associated/r1", "Calculated"], ["a/t1/size/~", "Original"], ["a-calculated/t1/associated/r2", "Calculated"],
    ]);
    expect(proof.premises[1]).toMatchObject({ subject: { id: "t1" }, object: { value: "12", datatype: "integer" } });
    const below = (id: string) => data(ask("explain", { id }, stepwise)).proof.fingerprint;
    expect(proof.fingerprint).toBe(digest([
      "procyon-proof 1", "reasoner 1.0", "mapping 1.0", "rule rule_own", "conclusion r1 near r2",
      `premise a-calculated@1 t1 associated r1 ${below("a-calculated/t1/associated/r1")}`,
      'premise a@1 t1 size ["12","integer",""]',
      `premise a-calculated@1 t1 associated r2 ${below("a-calculated/t1/associated/r2")}`,
    ].join("\n")));
    // A rule can say something directly. Then there is nothing else to show.
    expect(data(ask("explain", { id: "a-calculated/r2/near/r1" }, stepwise)).proof).toMatchObject({ premises: [], rule: { id: "rule_own" } });
  });

  test("an original fact, a hidden one and an invented one all have nothing to explain", () => {
    for (const id of ["a/t1/recorded/r1", "b-calculated/t1/associated/secret", "a/x/y/z"]) {
      expect(ask("explain", { id }, narrow)).toEqual(ask("explain", { id: "none/none/none/none" }, narrow));
    }
  });
});

describe("definitions", () => {
  test("describe terms, and refuse records", () => {
    const reply = data(ask("definitions", { id: "recorded" }));
    expect(reply.facts.map(fact => fact.predicate.id).sort()).toEqual(["rdfs_domain", "rdfs_range", "rdfs_subPropertyOf"]);
    expect(ask("definitions", { id: "t1" }).reason).toBe("not-found");
  });

  test("come with the notes about them", () => {
    const noted = new Engine(open(twoAudiences(drafts => { drafts[0].notes = [["Target", "missing", "Nobody has described this class."]]; }), STANDARD), "secret");
    expect(data(ask("definitions", { id: "Target" }, noted)).notes).toEqual([{ graph: "terms", reason: "missing", text: "Nobody has described this class." }]);
    expect(data(ask("definitions", { id: "Receptor" }, noted)).notes).toEqual([]);
  });

  test("that are too many to list don't keep anyone from the records", () => {
    const many = new Engine(open(twoAudiences(drafts => {
      for (let i = 0; i < 2000; i++) drafts[0].items!["Class" + i] = { label: "Class " + i, category: "class" };
    }), STANDARD), "secret");
    expect(ask("schema", {}, many).reason).toBe("budget");
    // An ontology can hold as many rules as it likes. They are listed page by page.
    const ruled = new Engine(open(twoAudiences(drafts => {
      for (let i = 0; i < 2000; i++) drafts[0].items!["rule" + i] = { label: "Rule " + i, category: "rule" };
    }), STANDARD), "secret");
    expect(data(ask("schema", {}, ruled)).classes).toHaveLength(3);
    expect(ask("search", { text: "", category: "rule" }, ruled)).toMatchObject({ total: 2001, returned: 25, complete: false });
    expect(data(ask("catalog", {}, many)).types.map(({ item, count }) => [item.id, count])).toEqual([["Receptor", 3], ["Record", 5], ["Target", 2]]);
  });

  test("the schema counts only visible records and links", () => {
    const { classes, relationships } = data(ask("schema", {}));
    expect(classes.map(({ item, broader, records }) => [item.id, broader, records])).toEqual([
      ["Receptor", ["Record"], 4], ["Record", [], 6], ["Target", ["Record"], 2],
    ]);
    expect(relationships.find(term => term.item.id === "recorded"))
      .toMatchObject({ from: ["Target"], to: ["Receptor"], broader: ["associated"], links: 6, literal: false });
    expect(relationships.find(term => term.item.id === "status")?.literal).toBe(true);
    expect(relationships.some(term => term.item.id.startsWith("rdf"))).toBe(false);
    expect(names(data(ask("search", { text: "", category: "rule" })).items)).toEqual(["Broader relationship"]);
    expect(data(ask("schema", {}, narrow)).classes[0].records).toBe(3);
  });
});

describe("paths", () => {
  const path = (from: string, to: string, hops = 4, on = engine) => ask("path", { from, to, hops }, on);

  test("are shortest, follow links both ways and prefer original evidence", () => {
    expect(data(path("r1", "plain")).paths.map(steps => steps.map(fact => fact.id))).toEqual([
      ["a/t1/recorded/r1", "a/t1/recorded/r10", "a/r10/near/plain"],
    ]);
    expect(data(path("r1", "plain", 2)).paths).toEqual([]);
    expect(data(path("r1", "r1")).paths).toEqual([]);
  });

  test("don't treat a shared class as a connection", () => {
    const reply = build([
      { id: "terms", role: "ontology", items: { C: { label: "C", category: "class" }, rdf_type: { label: "Type", category: "relationship" } } },
      { id: "a", role: "records", requires: ["terms"], items: { x: { label: "X", type: "C" }, y: { label: "Y", type: "C" } },
        facts: [["x", "rdf_type", "C"], ["y", "rdf_type", "C"]] },
    ]);
    expect(data(path("x", "y", 4, new Engine(open(reply, ["terms", "a"]), "s"))).paths).toEqual([]);
  });

  type Pair = [string, string];
  /** Records with nothing but links, from the pairs of names they join. */
  const linked = (pairs: Pair[]) => open(build([
    { id: "terms", role: "ontology", items: { link: { label: "Link", category: "relationship" } } },
    { id: "a", role: "records", requires: ["terms"], items: Object.fromEntries(pairs.flat().map(id => [id, { label: id }])), facts: pairs.map(([a, b]) => [a, "link", b]) },
  ]), ["terms", "a"]);
  const several = (prefix: string, count: number) => Array.from({ length: count }, (_, i) => prefix + i);
  /** Every record of one layer linked to every record of the next. */
  const joined = (layers: string[][]) => layers.slice(1).flatMap((layer, i) => layers[i].flatMap(a => layer.map((b): Pair => [a, b])));

  test("say when there are more equally short ones than are shown", () => {
    const middles = several("m", LIMITS.paths + 1);
    const reply = path("x", "y", 4, new Engine(linked(middles.flatMap((m): Pair[] => [["x", m], [m, "y"]])), "s"));
    expect(data(reply).paths).toHaveLength(LIMITS.paths);
    expect(reply).toMatchObject({ truncated: true, complete: false });
    expect(reply.total).toBeUndefined();
  });

  test("come in the order of their names from the first record on, wherever the search met", () => {
    const pairs = joined([["x"], ["a1", "a2"], ["b1", "b2"], ["c1", "c2"], ["y"]]);
    // Links that lead nowhere make the search grow from the other end.
    for (const busy of ["x", "y", "a1", "c2"]) {
      const crowd = new Engine(linked([...pairs, ...several("n", 50).map((n): Pair => [busy, n])]), "s");
      const between = (from: string, to: string) => data(path(from, to, 4, crowd)).paths.map(steps => {
        let at = from;
        return steps.map(({ id }) => {
          const [, subject, , object] = id.split("/");
          return at = subject === at ? object : subject;
        }).join(" ");
      });
      expect(between("x", "y")).toEqual(["a1 b1 c1 y", "a1 b1 c2 y", "a1 b2 c1 y", "a1 b2 c2 y", "a2 b1 c1 y"]);
      expect(between("y", "x")).toEqual(["c1 b1 a1 x", "c1 b1 a2 x", "c1 b2 a1 x", "c1 b2 a2 x", "c2 b1 a1 x"]);
    }
  });

  test("reach 20 links and no further, whichever way each link was recorded", () => {
    const chain = new Engine(linked(several("s", 21).map((_, i): Pair => i % 3 ? [`s${i}`, `s${i + 1}`] : [`s${i + 1}`, `s${i}`])), "s");
    const [steps] = data(path("s0", "s20", 20, chain)).paths;
    expect(steps).toHaveLength(20);
    expect(steps.flatMap(({ id }, i) => id.split("/").includes("s7") ? [i] : [])).toEqual([6, 7]);
    expect(data(path("s0", "s20", 19, chain)).paths).toEqual([]);
    expect(data(path("s0", "s21", 20, chain)).paths).toEqual([]);
    expect(path("s0", "s21", 21, chain).reason).toBe("invalid");
  });

  test("give the first few of more than a billion billion, without walking through the rest", () => {
    const layers = [["x"], ...several("l", 19).map(layer => several(layer + "n", 10)), ["y"]];
    const dense = new Engine(linked(joined(layers)), "s");
    const reply = path("x", "y", 20, dense);
    expect(reply).toMatchObject({ returned: LIMITS.paths, truncated: true });
    for (const steps of data(reply).paths) {
      expect(steps.map(fact => fact.subject.id)).toEqual(["x", ...steps.slice(0, -1).map(fact => (fact.object as { id: string }).id)]);
      expect(steps.at(-1)!.object).toMatchObject({ id: "y" });
    }
  });

  test("come from the quiet side when the other one starts at a hub, and stop at the limit of work", () => {
    const scope = linked([["x", "hub"], ...several("n", 3000).map((n): Pair => ["hub", n]), ["x", "a"], ["a", "b"], ["b", "c"], ["c", "y"], ["y", "d"], ["y", "e"]]);
    const search = (steps: number) => shortestPaths(scope, scope.find("x")!, scope.find("y")!, 20, undefined, new Budget(steps, new Run()));
    expect(search(100)).toHaveLength(1);
    expect(() => search(10)).toThrow("budget");
  });
});

describe("questions", () => {
  const find = (where: Condition[], type = "Target", on = engine) =>
    data(ask("pattern", { type, where }, on)).matches.map(({ item, counts }) => [item.id, ...counts]);
  const link = { predicate: "recorded", direction: "out" } as const;

  test("count, exclude, and combine conditions", () => {
    expect(find([])).toEqual([["t1"], ["t2"]]);
    expect(find([{ ...link, count: 2 }])).toEqual([["t1", 4]]);
    expect(find([{ ...link, count: "none" }])).toEqual([]);
    expect(find([{ predicate: "associated", direction: "out", count: "none" }])).toEqual([["t2", 0]]);
    expect(find([{ ...link, item: "r2" }, { predicate: "status", test: "is", value: "archived" }])).toEqual([["t2", 1]]);
  });

  test("put conditions on the neighbours too", () => {
    const nested: Condition = { ...link, where: [{ predicate: "near", direction: "out" }] };
    expect(find([nested])).toEqual([["t1", 1]]);
    expect(find([{ predicate: "recorded", direction: "in", where: [{ predicate: "status", test: "absent" }] }], "Receptor")).toEqual([]);
  });

  test("compare numbers and dates, and never guess when they can't be compared", () => {
    const value = (predicate: string, test: "from" | "to", text: string) => find([{ predicate, test, value: text }]);
    expect(value("size", "from", "9")).toEqual([["t1"]]);
    expect(value("size", "to", "9")).toEqual([]);
    expect(value("recordedOn", "to", "2026-12")).toEqual([]);
    expect(value("recordedOn", "from", "2026-12-30")).toEqual([["t1"]]);
    expect(value("status", "from", "9")).toEqual([]);
  });

  test("give the same miss for a hidden term, record or class as for an invented one", () => {
    for (const where of [[{ ...link, item: "secret" }], [{ ...link, item: "invented" }], [{ ...link, predicate: "invented" }]]) {
      expect(ask("pattern", { type: "Target", where }, narrow)).toMatchObject({ reason: "not-found", graphs: expect.any(Array) });
    }
    expect(ask("pattern", { type: "Target", where: [{ ...link, item: "secret" }] }, narrow))
      .toEqual(ask("pattern", { type: "Target", where: [{ ...link, item: "invented" }] }, narrow));
  });
});

describe("pages", () => {
  test("cover everything once, and a cursor works only for its own question, scope and version", () => {
    const first = ask("expand", { ...recorded, limit: 3 });
    expect(first).toMatchObject({ returned: 3, total: 4, reason: "page", complete: false, truncated: true });
    const next = { ...recorded, limit: 3, cursor: first.next };
    expect(ask("expand", next)).toMatchObject({ returned: 1, total: 4, complete: true, truncated: false });
    // The rest may come in pages of another size.
    expect(ask("expand", { ...next, limit: 500 })).toMatchObject({ returned: 1, total: 4, complete: true });
    expect(ask("expand", next, narrow).reason).toBe("expired");
    expect(ask("expand", { ...next, origin: "Origin of b" }).reason).toBe("expired");
    expect(ask("expand", { ...next, cursor: first.next + "x" }).reason).toBe("expired");
    expect(ask("search", { text: "", cursor: first.next }).reason).toBe("expired");
    expect(engine.answer({ v: 1, op: "catalog", input: {}, snapshot: narrow.scope.snapshot }).reason).toBe("expired");
  });

  test("stop at 500 neighbours and at the size limit, and always say so", () => {
    const big = (description: string) => {
      const receptors = Array.from({ length: 501 }, (_, i) => "r" + i);
      return new Engine(open(build([
        { id: "terms", role: "ontology", items: { link: { label: "Link", category: "relationship" } } },
        { id: "a", role: "records", requires: ["terms"],
          items: Object.fromEntries(["hub", ...receptors].map(id => [id, { label: id, description }])),
          facts: receptors.map((r): [string, string, string] => ["hub", "link", r]) },
      ]), ["terms", "a"]), "s");
    };
    const input = { id: "hub", predicate: "link", direction: "out", limit: 500 } as const;
    expect(ask("expand", input, big("short"))).toMatchObject({ returned: 500, total: 501, reason: "page", truncated: true });
    const reply = ask("expand", input, big("long ".repeat(600)));
    expect(reply).toMatchObject({ total: 501, reason: "bytes", complete: false, truncated: true });
    expect(reply.next).toBeDefined();
    expect(Buffer.byteLength(JSON.stringify(reply))).toBeLessThanOrEqual(LIMITS.bytes);
  });
});

test("malformed, oversized and unknown requests are refused, never repaired", () => {
  const good = { v: 1, op: "expand", input: recorded };
  const nest = (depth: number): Condition[] => [{ predicate: "recorded", direction: "out", ...(depth ? { where: nest(depth - 1) } : {}) }];
  const bad: unknown[] = [
    null, [], "x", {}, { ...good, v: 2 }, { ...good, op: "constructor" }, { ...good, op: "update" }, { ...good, op: "sparql" },
    { ...good, input: null }, { ...good, query: "SERVICE" }, { ...good, snapshot: [] },
    ...[{ limit: 501 }, { limit: 0 }, { limit: 1.5 }, { limit: "25" }, { graphs: ["b"] }, { id: "https://example.org/" },
      { direction: "both" }, { kind: "Guessed" }].map(extra => ({ ...good, input: { ...recorded, ...extra } })),
    { v: 1, op: "search", input: { text: "x".repeat(97) } }, { v: 1, op: "search", input: { text: "line\nbreak" } },
    { v: 1, op: "path", input: { from: "t1", to: "r1", hops: LIMITS.hops + 1 } },
    { v: 1, op: "pattern", input: { type: "Target", where: nest(3) } },
    { v: 1, op: "pattern", input: { type: "Target", where: Array(9).fill(nest(0)[0]) } },
    { v: 1, op: "pattern", input: { type: "Target", where: [{ predicate: "status", test: "is" }] } },
    { v: 1, op: "pattern", input: { type: "Target", where: [{ predicate: "status", test: "present", value: "x" }] } },
  ];
  for (const request of bad) expect(engine.answer(request).reason).toBe("invalid");
  expect(engine.answer({ v: 1, op: "pattern", input: { type: "Target", where: nest(2) } }).reason).toBeUndefined();
});

test("a deadline or a reader who left ends the work, and only a deadline counts as an incomplete answer", () => {
  const search = { v: 1, op: "search", input: { text: "" } };
  expect(engine.answer(search, new Run(performance.now() - 1))).toMatchObject({ reason: "timeout", truncated: true, complete: false });
  expect(engine.answer(search, new Run(Infinity, () => true))).toMatchObject({ reason: "cancelled", complete: false });
});

describe("a laboratory and an ontology of cells, each a source of its own", () => {
  const ALL = ["cells", "joint", "lab", "terms"];
  const both = new Engine(open(severalSources(), ALL), "secret");

  test("name the right source and version for each reason", () => {
    const { graphs } = ask("catalog", {}, both);
    const from = (id: string) => graphs.filter(graph => graph.id === id).map(({ origin, version }) => `${origin}@${version}`)[0];
    const reasons = (id: string) => data(ask("explain", { id }, both)).proof.premises.map(fact => [`${fact.subject.id} ${fact.predicate.id}`, from(fact.graph), fact.kind]);
    expect(reasons("joint/m1/owl_sameAs/p1")).toEqual([
      ["m1 gene", "Origin of lab@7", "Original"], ["p1 gene", "Origin of cells@2.0", "Original"],
    ]);
    expect(reasons("joint/c1/expresses/m1")).toEqual([
      ["m1 owl_sameAs", "Origin of joint@2.0+7+1", "Calculated"], ["c1 expresses", "Origin of cells@2.0", "Original"],
    ]);
  });

  test("share one record with the facts of both, and each fact keeps its source", () => {
    const { item, types, attributes } = data(ask("describe", { id: "both" }, both));
    expect(item).toMatchObject({ label: "B cell", code: "B-1", graph: "cells" });
    expect(types.map(({ graph }) => graph)).toEqual(["cells", "lab"]);
    expect(attributes.map(({ graph }) => graph)).toEqual(["lab"]);
    expect(names(data(ask("search", { text: "lymphocyte" }, both)).items)).toEqual(["B cell"]);
    const found = (predicate: string, direction: "in" | "out") => data(ask("expand", { id: "both", predicate, direction }, both)).edges.map(({ graph }) => graph);
    expect([found("expresses", "out"), found("holds", "in")]).toEqual([["cells"], ["lab"]]);
  });

  test("count the records of each source as a search there finds them, those of narrower classes included", () => {
    const deeper = new Engine(open(severalSources(drafts => {
      Object.assign(drafts[0].items!, {
        Naive: { label: "Naive cell", category: "class" }, rdfs_subClassOf: { label: "Kind of", category: "relationship" },
        Matter: { label: "Matter", category: "class" }, Tangible: { label: "Tangible thing", category: "class" },
      });
      drafts[0].facts!.push(["Naive", "rdfs_subClassOf", "Cell"], ["Cell", "rdfs_subClassOf", "Matter"], ["Molecule", "rdfs_subClassOf", "Matter"], ["Matter", "rdfs_subClassOf", "Tangible"]);
      drafts[1].items!.n1 = { label: "Naive T cell", type: "Naive" };
      drafts[1].facts!.push(["n1", "rdf_type", "Naive"]);
    }), ALL), "secret");
    const counted = data(ask("catalog", {}, deeper)).entries.filter(({ graph }) => graph.role === "records")
      .flatMap(({ graph, contents }) => contents.map(({ item, count, all = count }) => ({ origin: graph.origin, type: item.id, all })));
    expect(counted).toContainEqual({ origin: "Origin of cells", type: "Cell", all: 3 });
    // A broad class is there when it brings different records together. One that only repeats another isn't.
    expect(counted.filter(({ type }) => ["Matter", "Tangible"].includes(type))).toEqual([{ origin: "Origin of cells", type: "Matter", all: 4 }]);
    for (const { origin, type, all } of counted) expect([origin, type, ask("search", { text: "", category: "entity", origin, type }, deeper).total]).toEqual([origin, type, all]);
  });

  test("don't claim a record that one of them only links to", () => {
    const of = (origin: string) => data(ask("search", { text: "", origin, category: "entity" }, both)).items.map(({ id }) => id);
    expect([of("Origin of lab"), of("Origin of cells")]).toEqual([["both", "m1", "s1"], ["both", "p1", "c1"]]);
    expect(data(ask("catalog", {}, both)).entries.filter(({ graph }) => graph.role === "records").map(({ graph, contents }) => [graph.id, contents.map(({ item, count }) => [item.id, count])])).toEqual([
      ["cells", [["Cell", 2], ["Molecule", 1]]], ["lab", [["Cell", 1], ["Marker", 1], ["Sample", 1]]],
    ]);
    // Alone, the laboratory is all that names it.
    const lab = new Engine(open(severalSources(), ["lab", "terms"]), "secret");
    expect(data(ask("describe", { id: "c1" }, lab)).item).toMatchObject({ label: "T cell", graph: "lab" });
  });

  test("take the name of a record from whoever says something about it", () => {
    const renamed = new Engine(open(severalSources(drafts => {
      // The one that only links to it comes first by its identifier.
      [drafts[1].id, drafts[2].id] = ["z-cells", "a-lab"];
      drafts[2].items!.c1.label = "The T cell in question";
      drafts[3].requires = ["a-lab", "z-cells", "terms"];
    }), ["a-lab", "z-cells", "joint", "terms"]), "secret");
    expect(data(ask("search", { text: "in question" }, renamed)).items).toMatchObject([{ id: "c1", label: "T cell", graph: "z-cells" }]);
  });

  test("can be compared when only one of them has a new version", () => {
    const change = (drafts: Draft[]) => {
      drafts[2].facts!.push(["both", "holds", "s1"]);
      drafts[2].entry = { ...drafts[2].entry, version: "8" };
      drafts[3].facts!.pop();
      drafts[3].proofs!.pop();
      drafts[3].entry = { ...drafts[3].entry, version: "2.0+8+1" };
    };
    const next = publish(severalSources(), severalSources(change));
    const compared = (fixture: Fixture, granted: string[]) => {
      const reply = data(ask("changes", {}, new Engine(open(fixture, granted), "s", history(fixture, granted))));
      return [reply.before.map(({ id, version }) => `${id}@${version}`), reply.changes.map(({ change, fact }) => `${change} ${fact.id}`)];
    };
    expect(compared(next, ALL)).toEqual([["cells@2.0", "lab@7", "joint@2.0+7+1"], ["Added lab/both/holds/s1", "Removed joint/c1/expresses/m1"]]);
    expect(compared(next, ["terms", "lab"])).toEqual([["lab@7"], ["Added lab/both/holds/s1"]]);
    expect(compared(next, ["terms", "cells", "joint"])).toEqual([[], []]);
    // Then the other one changes. What came before belongs together again.
    const last = publish(next, severalSources(drafts => {
      change(drafts);
      drafts[1].facts!.push(["both", "expresses", "c1"]);
      drafts[1].entry = { ...drafts[1].entry, version: "2.1" };
      drafts[3].entry = { ...drafts[3].entry, version: "2.1+8+1" };
    }));
    expect(compared(last, ALL)).toEqual([["cells@2.0", "lab@8", "joint@2.0+8+1"], ["Added cells/both/expresses/c1"]]);
  });

  test("are refused with a proof that leads nowhere", () => {
    const refuse = (change: (proofs: NonNullable<GraphFile["proofs"]>) => void) => {
      const fixture = severalSources(), entry = fixture.manifest.graphs.find(({ id }) => id === "joint")!;
      const file = structuredClone(fixture.files.get(entry.sha256)!);
      change(file.proofs!);
      fixture.files.set(entry.sha256, file);
      expect(() => open(fixture, ALL)).toThrow(/^joint: has a proof with/);
    };
    // Six statements of one, seven of the other, and two conclusions.
    refuse(proofs => { proofs[0][1] = [15]; });
    refuse(proofs => { proofs[0][1] = [-1]; });
    refuse(proofs => { proofs[1][1] = [13]; });
  });
});

describe("comparing versions", () => {
  const older = twoAudiences(drafts => {
    drafts[1].facts = drafts[1].facts!.filter(([, , o]) => o !== "r10");
    drafts[1].facts.push(["t2", "recorded", "r1"]);
    drafts[1].values![0][2] = "Draft";
    drafts[2].facts!.pop();
    drafts[2].proofs!.pop();
    drafts[1].entry = { ...drafts[1].entry, version: "0" };
  });
  const live = publish(older, twoAudiences());
  const compared = (fixture: Fixture, granted: string[], id?: string) => {
    const reply = data(ask("changes", { id }, new Engine(open(fixture, granted), "s", history(fixture, granted))));
    return { before: reply.before.map(graph => `${graph.id}@${graph.version}`),
      changes: reply.changes.map(({ change, fact }) => [change, fact.id.replace(/~.*/, "~")]) };
  };

  test("lists added and removed statements, for one record or for all of them", () => {
    const calculated = ["Added", "a-calculated/t1/associated/r2"];
    expect(compared(live, STANDARD, "t1")).toEqual({ before: ["a@0", "a-calculated@1"], changes: [
      calculated, ["Added", "a/t1/recorded/r10"], ["Added", "a/t1/status/~"], ["Removed", "a/t1/status/~"],
    ] });
    expect(compared(live, STANDARD, "r1").changes).toEqual([["Removed", "a/t2/recorded/r1"]]);
    expect(compared(live, STANDARD).changes).toHaveLength(5);
  });

  test("says so when there is no earlier version", () => {
    expect(compared(twoAudiences(), STANDARD)).toEqual({ before: [], changes: [] });
    expect(ask("changes", { id: "ghost" }).reason).toBe("not-found");
  });

  test("isn't misled by a new name, which only puts links in another order", () => {
    const renamed = publish(twoAudiences(), twoAudiences(drafts => {
      drafts[1].items!.r1.label = "Zebra";
      drafts[1].entry = { ...drafts[1].entry, version: "2" };
    }));
    expect(compared(renamed, STANDARD)).toEqual({ before: ["a@1", "a-calculated@1"], changes: [] });
  });

  test("finds what was added to and taken from the release as a whole", () => {
    const grown = publish(twoAudiences(), twoAudiences(drafts => {
      delete drafts[1].items!.plain;
      drafts[1].items!.r11 = { label: "Receptor 11", type: "Receptor" };
      drafts[1].facts = drafts[1].facts!.filter(([, , o]) => o !== "plain").concat([["r11", "rdf_type", "Receptor"]]);
      drafts[1].entry = { ...drafts[1].entry, version: "2" };
    }));
    expect(compared(grown, STANDARD).changes).toEqual([["Removed", "a/r10/near/plain"], ["Added", "a/r11/rdf_type/Receptor"]]);
  });

  test("doesn't change when only a hidden graph is released, however often", () => {
    let later = live;
    for (const version of ["2", "3", "4"]) {
      later = publish(later, twoAudiences(drafts => {
        drafts[3].facts!.pop();
        drafts[3].items!.secret.label = "Hidden " + version;
        drafts[3].entry = { ...drafts[3].entry, version };
      }));
      expect(compared(later, STANDARD)).toEqual(compared(live, STANDARD));
    }
    expect(compared(later, EXTENDED).before).toEqual(["a@0", "a-calculated@1", "b@3", "b-calculated@1"]);
  });

  test("compares conclusions with the definitions they were calculated from", () => {
    const redefined = publish(live, twoAudiences(drafts => {
      drafts[0].facts!.push(["near", "rdfs_subPropertyOf", "associated"]);
      drafts[2].facts!.push(["r10", "associated", "plain"]);
      drafts[2].proofs!.push(["rule_subproperty", [["r10", "near", "plain"]], [["near", "rdfs_subPropertyOf", "associated"]]]);
    }));
    expect(compared(redefined, STANDARD).changes).toEqual([
      ["Added", "a-calculated/r10/associated/plain"], ["Added", "terms/near/rdfs_subPropertyOf/associated"],
    ]);
  });
});
