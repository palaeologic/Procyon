import { describe, expect, test } from "bun:test";
import { getIntrospectionQuery, printSchema, validateSchema, type GraphQLObjectType } from "graphql";
import type { Condition, Outputs, Reply } from "../contract/explorer.ts";
import { build, EXTENDED, open, STANDARD, twoAudiences, type Draft, type Fixture } from "./fixture.ts";
import { GraphqlEngine, type GraphqlRequest } from "./graphql.ts";
import { Engine } from "./index.ts";
import { Run } from "./run.ts";

const SECRET = "secret of this process";
/** Whatever a question asked for. */
interface Data { [name: string]: Data; [Symbol.iterator](): Iterator<Data> }
function reader(fixture: Fixture, granted = STANDARD, secret = SECRET) {
  const scope = open(fixture, granted), engine = new Engine(scope, secret), graphql = new GraphqlEngine(engine, secret);
  const answer = (query: string, more: Partial<GraphqlRequest> = {}, run?: Run) => graphql.answer({ query, ...more }, run);
  const ask = (query: string, variables?: Record<string, unknown>): unknown => {
    const { data, errors } = answer(query, { variables });
    if (errors) throw new Error(errors.map(error => error.message).join(" "));
    return JSON.parse(JSON.stringify(data));
  };
  return {
    scope, engine, graphql, answer, ask,
    /** The same, for a test that looks at a part of it. */
    look: (query: string, variables?: Record<string, unknown>) => ask(query, variables) as Data,
    refused: (query: string, variables?: Record<string, unknown>) => {
      const result = answer(query, { variables });
      expect(result.data).toBeUndefined();
      return result.errors![0].message;
    },
  };
}
const standard = reader(twoAudiences()), extended = reader(twoAudiences(), EXTENDED);

describe("a question", () => {
  test("asks for a class, its attributes and its links, with totals", () => {
    expect(standard.ask(`{ targets(first: 1) { total records { id label code type className notes { text } status recordedOn size recorded(first: 2) { total records { label } } } } }`)).toEqual({ targets: { total: 2, records: [{
      id: "t1", label: "Target 1", code: "T-001", type: "Target", className: "Target", notes: [], status: ["Recorded"], recordedOn: ["2026-12-30"], size: [12],
      recorded: { total: 3, records: [{ label: "Receptor 1" }, { label: "Receptor 2" }] },
    }] } });
  });

  test("brings the notes that people should read before they rely on a record", () => {
    expect(standard.ask(`{ record(id: "t2") { notes { reason text source } } }`)).toEqual({ record: { notes: [{ reason: "missing", text: "No allele is recorded for this target.", source: "Origin of a" }] } });
  });

  test("follows links against their direction", () => {
    expect(standard.ask(`{ receptors(search: "receptor 2") { records { inverseRecorded { total records { label } } } } }`)).toEqual({ receptors: { records: [{ inverseRecorded: { total: 2, records: [{ label: "Target 1" }, { label: "Target 2" }] } }] } });
  });

  test("tells recorded links from calculated ones, and why", () => {
    const { record } = standard.look(`{ record(id: "t1") { ... on Target { recorded: associated(kind: Original) { total } associated(kind: Calculated, first: 1) { total links { record { label } facts { text kind source why {
      rule meaning premises { text kind subject predicate object source version why { rule } } fingerprint } } } } } } }`);
    const proof = (standard.engine.answer({ v: 1, op: "explain", input: { id: "a-calculated/t1/associated/r1" } }) as Reply<"explain">).data!.proof;
    expect<unknown>(record).toEqual({ recorded: { total: 0 }, associated: { total: 2, links: [{ record: { label: "Receptor 1" }, facts: [{ text: "Target 1 → Association → Receptor 1", kind: "Calculated", source: "Origin of a-calculated", why: {
      rule: "Broader relationship", meaning: null, fingerprint: proof.fingerprint,
      premises: [
        { text: "Target 1 → Recorded link → Receptor 1", kind: "Original", subject: "t1", predicate: "recorded", object: "r1", source: "Origin of a", version: "1", why: null },
        { text: "Recorded link → Kind of → Association", kind: "Original", subject: "recorded", predicate: "rdfs_subPropertyOf", object: "associated", source: "Origin of terms", version: "1", why: null },
      ],
    } }] }] } });
  });

  test("goes on asking why, down to what was recorded", () => {
    const stepwise = reader(twoAudiences(drafts => {
      drafts[0].items!.rule_own = { label: "Own rule", category: "rule", description: "Made for this test." };
      drafts[2].facts!.push(["r1", "near", "r2"]);
      drafts[2].proofs!.push(["rule_own", [["t1", "associated", "r1"], ["t1", "size", "12"]], [], 2]);
    }));
    expect<unknown>(stepwise.ask(`{ record(id: "r1") { ... on Receptor { near { links { facts { why { rule meaning premises { text kind object why { rule premises { text kind why { rule } } } } } } } } } } }`)).toEqual({ record: { near: { links: [{ facts: [{ why: {
      rule: "Own rule", meaning: "Made for this test.", premises: [
        { text: "Target 1 → Association → Receptor 1", kind: "Calculated", object: "r1", why: { rule: "Broader relationship", premises: [
          { text: "Target 1 → Recorded link → Receptor 1", kind: "Original", why: null }, { text: "Recorded link → Kind of → Association", kind: "Original", why: null },
        ] } },
        { text: "Target 1 → Size → 12", kind: "Original", object: null, why: null },
      ],
    } }] }] } } });
  });

  test("counts a neighbour once and shows every source that says so", () => {
    const query = `{ record(id: "t1") { ... on Target { recorded { total links { record { id } facts { source } } } } } }`;
    expect<unknown>(extended.look(query).record.recorded).toEqual({ total: 4, links: [
      { record: { id: "r1" }, facts: [{ source: "Origin of a" }] }, { record: { id: "r2" }, facts: [{ source: "Origin of a" }, { source: "Origin of b" }] },
      { record: { id: "r10" }, facts: [{ source: "Origin of a" }] }, { record: { id: "secret" }, facts: [{ source: "Origin of b" }] },
    ] });
    expect(new Set<unknown>(extended.look(`{ record(id: "t1") { ... on Target { status } } }`).record.status)).toEqual(new Set(["Recorded", "Hidden status"]));
  });

  test("finds the same records as the Ask page and the search box, for every kind of condition", () => {
    const cases: [string, Condition[]][] = [
      [`status: { is: "RECORDED" }`, [{ predicate: "status", test: "is", value: "RECORDED" }]],
      [`status: { contains: "chiv" }`, [{ predicate: "status", test: "contains", value: "chiv" }]],
      [`size: { present: true }`, [{ predicate: "size", test: "present" }]], [`size: { present: false }`, [{ predicate: "size", test: "absent" }]],
      [`size: { from: 12, to: 12.5 }`, [{ predicate: "size", test: "from", value: "12" }, { predicate: "size", test: "to", value: "12.5" }]],
      [`recordedOn: { to: "2026-12-29" }`, [{ predicate: "recordedOn", test: "to", value: "2026-12-29" }]],
      [`recorded: {}`, [{ predicate: "recorded", direction: "out" }]], [`recorded: { atLeast: 2 }`, [{ predicate: "recorded", direction: "out", count: 2 }]],
      [`associated: { none: true }`, [{ predicate: "associated", direction: "out", count: "none" }]], [`recorded: { record: "r1" }`, [{ predicate: "recorded", direction: "out", item: "r1" }]],
      [`recorded: { where: { inverseRecorded: { atLeast: 2 } } }`, [{ predicate: "recorded", direction: "out", where: [{ predicate: "recorded", direction: "in", count: 2 }] }]],
      [`status: null, recorded: { record: null, atLeast: null, where: null }`, [{ predicate: "recorded", direction: "out" }]],
    ];
    for (const { ask, engine } of [standard, extended]) {
      for (const [where, conditions] of cases) {
        const { data } = engine.answer({ v: 1, op: "pattern", input: { type: "Target", where: conditions } }) as Reply<"pattern">;
        const records = (data as Outputs["pattern"]).matches.map(({ item: { id } }) => ({ id }));
        expect(ask(`{ targets(where: { ${where} }) { total records { id } } }`)).toEqual({ targets: { total: records.length, records } });
      }
      for (const text of ["", "receptor", "t-001", "Émile", "9", "nothing"]) {
        const reply = engine.answer({ v: 1, op: "search", input: { text, category: "entity" } }) as Reply<"search">;
        const records = { total: reply.total, records: reply.data!.items.map(({ id }) => ({ id })) };
        expect(ask(`query ($text: String) { records(search: $text) { total records { id } } }`, { text })).toEqual({ records });
      }
    }
    // The same conditions narrow down what a link leads to.
    expect(standard.ask(`{ record(id: "t1") { ... on Target { recorded(where: { inverseRecorded: { atLeast: 2 } }) { total records { id } } } } }`)).toEqual({ record: { recorded: { total: 1, records: [{ id: "r2" }] } } });
  });

  test("goes on page by page, and only with a cursor of the same list", () => {
    const { look, refused } = standard;
    const query = `query ($after: String) { record(id: "t1") { ... on Target { recorded(first: 2, after: $after) { records { id } next } } } }`;
    const { record: { recorded: first } } = look(query), { record: { recorded: second } } = look(query, { after: first.next });
    expect<unknown>([...first.records, ...second.records]).toEqual([{ id: "r1" }, { id: "r2" }, { id: "r10" }]);
    expect(second.next).toBeNull();
    const expired = "`after` doesn't work any more. It fits the same question on the same data, for 10 minutes. Start again without it.";
    for (const list of [`targets(first: 1, after: $after)`, `receptors(after: $after)`, `receptors(search: "r", after: $after)`]) expect(refused(`query ($after: String) { ${list} { total } }`, { after: first.next })).toBe(expired);
    expect(refused(query.replace("t1", "t2"), { after: first.next })).toBe(expired);
    expect(refused(query, { after: "2.99999999.forged" })).toBe(expired);
    expect(extended.refused(query, { after: first.next })).toBe(expired);
    const changed = reader(twoAudiences(drafts => { drafts[1].entry = { ...drafts[1].entry, version: "2" }; }));
    expect(changed.refused(query, { after: first.next })).toBe(expired);
  });

  test("is answered as a whole or not at all, and says which data it is about", () => {
    const { answer, scope } = standard;
    expect(answer("{ records { total } }")).toEqual({ data: { records: { total: 6 } }, extensions: { snapshot: scope.snapshot } });
    expect(answer(`{ a: records { total } b: records(after: "1.1.x") { total } }`)).toMatchObject({ errors: [{}] });
    expect(answer(`{ a: records { total } b: records(after: "1.1.x") { total } }`).data).toBeUndefined();
  });
});

describe("the schema", () => {
  test("is valid and can be read by ordinary tools", () => {
    for (const { graphql, look } of [standard, extended]) {
      expect(validateSchema(graphql.schema)).toEqual([]);
      expect<unknown>(look(getIntrospectionQuery({ descriptions: true })).__schema.queryType.name).toBe("Query");
    }
    // The fixture has a class of its own that is called Record.
    const fields = (standard.graphql.schema.getType("Target") as GraphQLObjectType).getFields();
    expect(String(fields.status.type)).toBe("[Value!]!");
    expect(String(fields.recorded.type)).toBe("ReceptorLinks!");
    expect(fields.recorded.args.map(({ name, type }) => `${name}: ${type}`)).toEqual(["first: Int!", "after: String", "kind: Kind", "where: ReceptorWhere"]);
    expect(standard.ask(`{ records { total } record2s { total } targets { total } }`)).toEqual({ records: { total: 6 }, record2s: { total: 5 }, targets: { total: 2 } });
  });

  /** A small ontology with everything that is awkward in one. */
  const awkward = (change: (drafts: Draft[]) => void = () => {}) => {
    const [cls, rel] = [(label: string) => ({ label, category: "class" as const }), (label: string) => ({ label, category: "relationship" as const })];
    const drafts: Draft[] = [{
      id: "terms", role: "ontology",
      items: {
        Cell: cls("Cell"), TCell: cls("T cell"), Helper: cls("Helper T cell"), Same: cls("Same as T cell"), Molecule: cls("Molecule"), Empty: cls("Nothing is in here"),
        rdf_type: rel("Type"), rdfs_subClassOf: rel("Kind of"), rdfs_domain: rel("From"), rdfs_range: rel("To"),
        Cell_makes: rel("Makes"), Helper_makes: rel("Makes"), helps: rel("Helps"), maker: rel("Made by"), mass: rel("Mass"), seen: rel("Seen"), unused: rel("Unused"),
      },
      facts: [
        ["TCell", "rdfs_subClassOf", "Cell"], ["Helper", "rdfs_subClassOf", "TCell"], ["Same", "rdfs_subClassOf", "TCell"], ["TCell", "rdfs_subClassOf", "Same"], ["Empty", "rdfs_subClassOf", "Cell"],
        ["Cell_makes", "rdfs_domain", "Cell"], ["Cell_makes", "rdfs_range", "Molecule"], ["Helper_makes", "rdfs_domain", "Helper"], ["Helper_makes", "rdfs_range", "Molecule"],
        ["helps", "rdfs_domain", "Helper"], ["helps", "rdfs_range", "Cell"], ["mass", "rdfs_domain", "Molecule"], ["unused", "rdfs_domain", "Cell"],
      ],
      values: [["mass", "rdfs_range", "decimal"]],
    }, {
      id: "a", role: "records", requires: ["terms"],
      items: { c: { label: "C", type: "Cell" }, t: { label: "T", type: "TCell" }, h: { label: "H", type: "Helper" }, s: { label: "S", type: "Same" }, m: { label: "M", type: "Molecule" }, x: { label: "X" } },
      facts: [["h", "Cell_makes", "m"], ["h", "Helper_makes", "m"], ["h", "helps", "c"], ["c", "helps", "t"], ["m", "maker", "h"], ["x", "seen", "m"], ["m", "seen", "x"]],
      values: [["m", "mass", "0.1", "decimal"], ["m", "mass", "12345678901234567890.5", "decimal"], ["m", "mass", "about two"], ["h", "mass", "7", "integer"], ["m", "maker", "Nobody knows"], ["x", "seen", "true", "boolean"], ["t", "seen", "2026", "gYear"]],
    }];
    change(drafts);
    return reader(build(drafts), ["terms", "a"]);
  };

  test("puts narrower classes into broader ones, so that a list can hold several", () => {
    const { ask, graphql } = awkward();
    expect(validateSchema(graphql.schema)).toEqual([]);
    expect(ask(`{ cells { total records { __typename id ... on Helper { helps { records { id } } } } } }`)).toEqual({ cells: { total: 4, records: [
      { __typename: "OtherCell", id: "c" }, { __typename: "Helper", id: "h", helps: { records: [{ id: "c" }] } }, { __typename: "OtherSame", id: "s" }, { __typename: "OtherTCell", id: "t" },
    ] } });
    expect(ask(`{ tCells { total } helpers { total } sames { total } records { total } }`)).toEqual({ tCells: { total: 3 }, helpers: { total: 1 }, sames: { total: 3 }, records: { total: 6 } });
    // There is nothing to ask about a class without records.
    expect(Object.keys(graphql.schema.getTypeMap()).filter(name => name.includes("Empty"))).toEqual([]);
  });

  test("has a field for everything the records say, also where the definitions don't expect it", () => {
    const { ask } = awkward();
    expect(ask(`{ helpers { records { cellMakes { total } helperMakes { total } mass inverseHelps { total } unused { total } } } }`)).toEqual({ helpers: { records: [
      { cellMakes: { total: 1 }, helperMakes: { total: 1 }, mass: [7], inverseHelps: { total: 0 }, unused: { total: 0 } },
    ] } });
    expect(ask(`{ cells(search: "c") { records { helps { total } } } record(id: "x") { __typename ... on OtherRecord { seen { records { id } } seenValues } } }`))
      .toEqual({ cells: { records: [{ helps: { total: 1 } }] }, record: { __typename: "OtherRecord", seen: { records: [{ id: "m" }] }, seenValues: [true] } });
    expect(ask(`{ molecules { records { maker { records { __typename id } } makerValues inverseSeen { records { id } } } } }`))
      .toEqual({ molecules: { records: [{ maker: { records: [{ __typename: "Helper", id: "h" }] }, makerValues: ["Nobody knows"], inverseSeen: { records: [{ id: "x" }] } }] } });
  });

  test("gives numbers as numbers, unless that would change them", () => {
    const [{ mass }] = awkward().look(`{ molecules { records { mass } } }`).molecules.records;
    expect(new Set<unknown>(mass)).toEqual(new Set([0.1, "12345678901234567890.5", "about two"]));
  });

  test("stays the same when only records change, apart from classes that gain or lose their last one", () => {
    const more = awkward(drafts => {
      drafts[1].items!.m2 = { label: "M2", type: "Molecule" };
      drafts[1].facts!.push(["h", "Cell_makes", "m2"]);
    });
    expect(printSchema(more.graphql.schema)).toBe(printSchema(awkward().graphql.schema));
  });
});

describe("a record with several classes", () => {
  const kind = (label: string) => ({ label, category: "class" as const }), link = (label: string) => ({ label, category: "relationship" as const });
  // x is recorded as a T cell. A rule finds that it is a helper cell and a memory cell too.
  const { ask, engine } = reader(build([
    { id: "terms", role: "ontology", items: {
      Cell: kind("Cell"), TCell: kind("T cell"), Helper: kind("Helper cell"), Memory: kind("Memory cell"), BCell: kind("B cell"), helps: link("Helps"), lasts: link("Lasts"),
      rdf_type: link("Type"), rdfs_subClassOf: link("Kind of"), rdfs_domain: link("Starts from"), rdfs_range: link("Leads to"), rule_own: { label: "Own", category: "rule" } },
      facts: [["TCell", "rdfs_subClassOf", "Cell"], ["BCell", "rdfs_subClassOf", "Cell"], ["Memory", "rdfs_subClassOf", "Cell"], ["Helper", "rdfs_subClassOf", "TCell"],
        ["helps", "rdfs_domain", "Helper"], ["helps", "rdfs_range", "BCell"], ["lasts", "rdfs_domain", "Memory"]] },
    { id: "a", role: "records", requires: ["terms"], entry: { audience: "x" },
      items: { x: { label: "X", type: "TCell" }, y: { label: "Y", type: "TCell" }, z: { label: "Z", type: "BCell" }, nothing: { label: "Nothing" } },
      facts: [["x", "rdf_type", "TCell"], ["y", "rdf_type", "TCell"], ["z", "rdf_type", "BCell"], ["x", "helps", "z"]], values: [["x", "lasts", "30", "integer"]] },
    { id: "ac", role: "conclusions", requires: ["a", "terms"], entry: { audience: "x" }, facts: [["x", "rdf_type", "Helper"], ["x", "rdf_type", "Memory"]],
      proofs: [["rule_own", [["x", "rdf_type", "TCell"]], []], ["rule_own", [["x", "rdf_type", "TCell"]], []]] },
  ]), ["terms", "a", "ac"]);

  test("is in the list of each, as on the Ask page, and counts once in a broader one", () => {
    for (const [type, list, ids] of [["Cell", "cells", ["x", "y", "z"]], ["TCell", "tCells", ["x", "y"]], ["Helper", "helpers", ["x"]], ["Memory", "memories", ["x"]], ["BCell", "bCells", ["z"]]] as const) {
      expect(ask(`{ ${list} { total records { id } } }`)).toEqual({ [list]: { total: ids.length, records: ids.map(id => ({ id })) } });
      const { data } = engine.answer({ v: 1, op: "pattern", input: { type, where: [] } }) as Reply<"pattern">;
      expect(data!.matches.map(({ item }) => item.id)).toEqual([...ids]);
    }
    expect(ask("{ records { total } }")).toEqual({ records: { total: 4 } });
  });

  test("has the fields of each, and the type of the first that fits the list", () => {
    expect(ask(`{ memories { records { __typename className lasts helps { total } } } }`)).toEqual({ memories: { records: [{ __typename: "Memory", className: "Helper cell", lasts: [30], helps: { total: 1 } }] } });
    expect(ask(`{ cells { records { __typename id ... on Helper { lasts } } } }`)).toEqual({ cells: { records: [{ __typename: "Helper", id: "x", lasts: [30] }, { __typename: "OtherTCell", id: "y" }, { __typename: "BCell", id: "z" }] } });
    expect(ask(`{ bCells { records { inverseHelps(where: { lasts: { from: 30 } }) { records { __typename id } } } } }`)).toEqual({ bCells: { records: [{ inverseHelps: { records: [{ __typename: "Helper", id: "x" }] } }] } });
    expect(ask(`{ records { records { __typename } } }`)).toEqual({ records: { records: ["OtherRecord", "Helper", "OtherTCell", "BCell"].map(__typename => ({ __typename })) } });
  });
});

describe("what a reader may not see", () => {
  /** Another ontology that only the extended audience may read, with names that would clash with visible ones. */
  const withHidden = (change: (drafts: Draft[]) => void = () => {}) => twoAudiences(drafts => {
    drafts.push(
      { id: "terms2", role: "ontology", items: {
        target: { label: "Target", category: "class", description: "A hidden class." }, Vault: { label: "Vault", category: "class" }, A_status: { label: "Status", category: "relationship" },
        locks: { label: "Locks", category: "relationship", description: "A hidden relationship." },
      } },
      { id: "c", role: "records", requires: ["terms2"], entry: { audience: "extended" }, items: { v1: { label: "Vault 1", type: "Vault" }, v2: { label: "Vault 2", type: "target" } }, facts: [["v1", "locks", "v2"]], values: [["v1", "A_status", "Closed"]] },
    );
    change(drafts);
  });
  const everyone = [...EXTENDED, "terms2", "c"];

  test("leaves no trace in the schema, and doesn't even change a name", () => {
    const [plain, hidden] = [printSchema(standard.graphql.schema), printSchema(reader(withHidden()).graphql.schema)];
    expect(hidden).toBe(plain);
    const full = printSchema(reader(withHidden(), everyone).graphql.schema);
    for (const text of ["Vault", "locks", "hidden"]) {
      expect(plain).not.toContain(text);
      expect(full).toContain(text);
    }
  });

  test("gets the same answer as in a world where it was never there, in every place where a name can go", () => {
    const [hidden, never] = [reader(withHidden()), reader(twoAudiences(drafts => { drafts.splice(3, 2); }))];
    const questions = (id: string, type: string, field: string) => [
      `{ record(id: "${id}") { id label } }`, `{ records(search: "${id}") { total records { id } } }`, `{ targets(where: { recorded: { record: "${id}" } }) { total } }`, `{ targets(where: { status: { is: "${id}" } }) { total } }`,
      `{ ${field} { total } }`, `{ record(id: "t1") { ... on ${type} { id } } }`, `{ targets { records { ${field} } } }`, `{ targets(where: { ${field}: {} }) { total } }`,
      `{ __type(name: "${type}") { name description } }`, `query ($x: ${type}Where) { targets(where: $x) { total } }`, `{ record(id: "t1") { ... on Target { recorded { links { facts { ${field} } } } } } }`,
    ];
    for (const question of [...questions("secret", "Vault", "vaults"), ...questions("v1", "Vault", "locks"), ...questions("Receptor 99", "Target2", "aStatus")]) {
      expect(JSON.stringify(hidden.answer(question))).toBe(JSON.stringify(never.answer(question)));
    }
  });

  test("changes nothing when it changes", () => {
    const changed = reader(withHidden(drafts => {
      drafts[3].facts!.push(["r2", "near", "secret"]);
      drafts.at(-1)!.items!.v3 = { label: "Vault 3", type: "Vault" };
    }));
    const before = reader(withHidden());
    const query = `{ records { total records { __typename id label code description type className ... on Target { status recorded { total links { record { id } facts { id source version } } } associated { total } } ... on Receptor { inverseRecorded { total } } } } }`;
    expect(JSON.stringify(changed.answer(query))).toBe(JSON.stringify(before.answer(query)));
    expect(printSchema(changed.graphql.schema)).toBe(printSchema(before.graphql.schema));
    for (const text of ["secret", "Receptor 99", "Hidden status", "Origin of b", "Vault"]) expect(JSON.stringify(before.answer(query))).not.toContain(text);
  });

  test("isn't there for someone without any access", () => {
    const { ask, graphql } = reader(twoAudiences(), []);
    expect(ask(`{ records { total records { id } } record(id: "t1") { id } }`)).toEqual({ records: { total: 0, records: [] }, record: null });
    expect(Object.keys(graphql.schema.getQueryType()!.getFields())).toEqual(["record", "records"]);
  });
});

describe("a question that can't be asked", () => {
  const { refused, answer } = standard;

  test("is one that would change something", () => {
    for (const query of [`mutation { createTarget(label: "x") { id } }`, `subscription { targets { total } }`, `query A { records { total } } mutation B { a }`]) {
      expect(refused(query)).toBe("Procyon is for reading. Change the data where it lives.");
    }
  });

  test("gets an explanation with a place", () => {
    expect(answer("{\n  targets {\n    records { lable }\n  }\n}").errors![0].toJSON()).toEqual({ message: 'Cannot query field "lable" on type "Target". Did you mean "label"?', locations: [{ line: 3, column: 15 }] });
    expect(answer("{ targets {").errors![0].toJSON()).toMatchObject({ message: "Syntax Error: Expected Name, found <EOF>.", locations: [{ line: 1, column: 12 }] });
    expect(refused("query A { records { total } } query B { records { total } }")).toBe("Write one query, or say with `operationName` which one to run.");
    expect(answer("query A { records { total } }", { operationName: "B" }).errors![0].message).toBe("No query here has the name in `operationName`.");
    expect(refused(`{ targets(where: { status: { is: [1] } }) { total } }`)).toContain("This has to be text, a number, true or false.");
    expect(refused(`query ($n: Int!) { targets(first: $n) { total } }`, { n: "five" })).toStartWith('Variable "$n" has invalid value');
  });

  test("is refused before it runs when lists multiply too much", () => {
    const numbers = Array.from({ length: 40 }, (_, i) => i);
    const busy = reader(twoAudiences(drafts => {
      for (const i of numbers) Object.assign(drafts[1].items!, { [`t${i}`]: { label: `Target ${i}`, type: "Target" }, [`r${i}`]: { label: `Receptor ${i}`, type: "Receptor" } });
      drafts[1].facts = numbers.flatMap(i => numbers.map((j): [string, string, string] => [`t${i}`, "recorded", `r${j}`]));
    }));
    const nested = (first: number) => `{ targets(first: ${first}) { records { recorded(first: ${first}) { records { inverseRecorded(first: ${first}) { records { id label } } } } } } }`;
    expect(busy.look(nested(5)).targets.records).toHaveLength(5);
    expect(busy.refused(nested(500))).toBe("This question could bring back up to 131,282 values, and 100,000 is the most. Lists inside lists multiply, so ask for fewer records with `first`, above all in `targets`.");
    expect(busy.refused(`query ($n: Int = 500) { targets(first: $n) { ...A } } fragment A on TargetList { records { recorded(first: $n) { ...B } } } fragment B on ReceptorLinks { records { inverseRecorded(first: $n) { links { record { id label code description } } } } }`)).toStartWith("This question could bring back up to");
    // Two fragments of two that ask for two each: a short question for more than anyone could count.
    const doubling = Array.from({ length: 60 }, (_, i) => `fragment f${i} on Target { a${i}: recorded { records { inverseRecorded { records { ...f${i + 1} } } } } b${i}: recorded { records { inverseRecorded { records { ...f${i + 1} } } } } }`).join(" ");
    expect(busy.refused(`{ targets { records { ...f0 } } } ${doubling} fragment f60 on Target { id }`)).toStartWith("This question could bring back far too many values");
    // A long name is repeated with every value.
    expect(busy.refused(`{ records(first: 500) { records { ${"a".repeat(50_000)}: id } } }`)).toStartWith("This question could bring back up to");
  });

  test("is refused when it is too long, too deep or repeats itself", () => {
    expect(refused(`{ ${"a: records { total } ".repeat(2500)} }`)).toContain("Document contains more than 10000 tokens");
    expect(refused(`{ records { records { ${"id ".repeat(9000)} } } }`)).toBe("This question repeats the same fields too often. Write each of them once.");
    expect(refused(`{ __schema { types { fields { type { fields { type { fields { name } } } } } } } }`)).toBe("Maximum introspection depth exceeded");
    expect(refused("{ records(first: 501) { total } }")).toBe("`first` can be from 0 to 500. Use `after` to go on from there.");
    expect(refused("query ($n: Int!) { records(first: $n) { total } }", { n: -1 })).toBe("`first` can be from 0 to 500. Use `after` to go on from there.");
    expect(refused(`{ targets(where: { recorded: { where: { inverseRecorded: { where: { recorded: { where: { inverseRecorded: {} } } } } } } }) { total } }`)).toStartWith("A question can have up to 8 conditions");
    expect(refused(`{ targets(where: { status: { is: "${"x".repeat(97)}" } }) { total } }`)).toStartWith("A question can have up to 8 conditions");
  });

  test("is stopped when its time is over or nobody waits any more", () => {
    expect(answer("{ records { total } }", {}, new Run(performance.now() - 1)).errors![0].message).toBe("This question took too long and was stopped. Ask for less at a time.");
    expect(answer("{ records { total } }", {}, new Run(Infinity, () => true)).errors![0].message).toBe("This question was cancelled.");
  });

  test("because of a mistake in Procyon is an error, and is never described", () => {
    const { graphql, scope } = reader(twoAudiences());
    expect(graphql.schema).toBeDefined();
    scope.at.labels = undefined as never;
    expect(() => graphql.answer({ query: `{ records { records { label } } }` })).toThrow(TypeError);
  });
});
