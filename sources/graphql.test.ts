import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Unusable } from "../server/releases.ts";
import { Export } from "./export.ts";
import { isOneQuery } from "./graphql/api.ts";
import { importGraphql, type Options } from "./graphql.ts";

// A GraphQL API in miniature. It knows just enough of the language to answer the importer.

type Data = Record<string, unknown>;
type Resolve = (args: Data) => unknown;
interface Selection { alias: string; name: string; on?: string; args: Data; inside: Selection[] }
interface Asked { query: string; variables: Data; headers: Headers }

/** `types` holds fields in the way GraphQL writes them, such as "robots(first: Int, after: String): [Robot!]". */
interface Schema { types: Record<string, string[]>; unions?: Record<string, string[]>; interfaces?: Record<string, string[]>; enums?: Record<string, Record<string, string | null>>; about?: Record<string, string> }

const SCALARS = ["ID", "Int", "Float", "String", "Boolean"];

function describeTypes({ types, unions = {}, interfaces = {}, enums = {}, about = {} }: Schema) {
  const kindOf = (name: string) => name in unions ? "UNION" : name in interfaces ? "INTERFACE" : name in enums ? "ENUM" : name in types ? "OBJECT" : "SCALAR";
  const ref = (text: string): object => text.endsWith("!") ? { kind: "NON_NULL", name: null, ofType: ref(text.slice(0, -1)) }
    : text.startsWith("[") ? { kind: "LIST", name: null, ofType: ref(text.slice(1, -1)) } : { kind: kindOf(text), name: text, ofType: null };
  const field = (text: string) => {
    const [, name, args = "", type] = /^(.+?)(?:\((.*)\))?: (\S+)$/s.exec(text)!;
    return { name, description: about[name] ?? null, type: ref(type), args: args.split(", ").filter(Boolean).map(arg => ({ name: arg.split(": ")[0], defaultValue: null, type: ref(arg.split(": ")[1]) })) };
  };
  const names = new Set([...SCALARS, ...Object.values(types).flat().flatMap(text => /: \[?(\w+)[!\]]*$/.exec(text)![1])]);
  return {
    queryType: { name: "Query" }, mutationType: "Mutation" in types ? { name: "Mutation" } : null, subscriptionType: null,
    types: [...new Set([...Object.keys(types), ...Object.keys(unions), ...names])].map(name => ({
      kind: kindOf(name), name, description: about[name] ?? null, fields: types[name]?.map(field) ?? null, possibleTypes: (unions[name] ?? interfaces[name])?.map(name => ({ name })) ?? null,
      enumValues: enums[name] ? Object.entries(enums[name]).map(([name, description]) => ({ name, description })) : null,
    })),
  };
}

function parse(query: string, variables: Data): Selection[] {
  const tokens = query.match(/\.\.\.|\w+|[{}():$]/g)!;
  let at = tokens.indexOf("{");
  const selections = (): Selection[] => {
    const found: Selection[] = [];
    for (at++; tokens[at] !== "}"; at++) {
      if (tokens[at] === "...") {
        const on = tokens[at + 2];
        at += 3;
        found.push({ alias: "", name: "", on, args: {}, inside: selections() });
        continue;
      }
      const alias = tokens[at];
      if (tokens[at + 1] === ":") at += 2;
      const one: Selection = { alias, name: tokens[at], args: {}, inside: [] };
      if (tokens[at + 1] === "(") {
        for (at += 2; tokens[at] !== ")"; at++) {
          const [name, isVariable] = [tokens[at], tokens[at + 2] === "$"];
          one.args[name] = isVariable ? variables[tokens[at += 3]] : Number(tokens[at += 2]);
        }
      }
      if (tokens[at + 1] === "{") {
        at++;
        one.inside = selections();
      }
      found.push(one);
    }
    return found;
  };
  return selections();
}

const servers: { stop: (force: boolean) => unknown }[] = [];
afterEach(() => { for (const server of servers.splice(0)) server.stop(true); });

/** Starts the API. `before` can answer in its place, or do something first. */
function api(schema: Schema, root: Record<string, unknown>, before: (asked: Asked, count: number) => Response | undefined | void = () => {}) {
  const asked: Asked[] = [];
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 0, async fetch(request) {
    const { query, variables } = await request.json() as Asked;
    asked.push({ query, variables, headers: request.headers });
    const answer = before(asked.at(-1)!, asked.length);
    if (answer) return answer;
    const errors: object[] = [];
    const fill = (node: Data, selections: Selection[], path: string[]): Data => Object.assign({}, ...selections.map(({ alias, name, on, args, inside }) => {
      if (on) return on === node.__typename ? fill(node, inside, path) : {};
      try {
        const value = typeof node[name] === "function" ? (node[name] as Resolve)(args) : node[name] ?? null;
        const down = (value: unknown): unknown => Array.isArray(value) ? value.map(down) : value && inside.length ? fill(value as Data, inside, [...path, alias]) : value;
        return { [alias]: down(value) };
      } catch (error) {
        errors.push({ message: (error as Error).message, path: [...path, alias] });
        return { [alias]: null };
      }
    }) as Data[]);
    const data = fill({ __schema: describeTypes(schema), __typename: "Query", ...root }, parse(query, variables), []);
    return Response.json({ data, ...(errors.length ? { errors } : {}) });
  } });
  servers.push(server);
  return { address: new URL(`http://127.0.0.1:${server.port}/graphql`), asked };
}

/** Pages the way Relay does. More than `most` at once is refused. */
const pages = (all: () => unknown[], most = 100): Resolve => ({ first = 100, after }) => {
  if (first as number > most) throw new Error(`canary: at most ${most}`);
  const start = after === undefined ? 0 : Number(String(after).slice(1)), end = start + (first as number);
  return { pageInfo: { hasNextPage: end < all().length, endCursor: `c${Math.min(end, all().length)}` }, edges: all().slice(start, end).map(node => ({ node })) };
};
const connection = (name: string) => ({ [`${name}Connection`]: ["pageInfo: PageInfo!", `edges: [${name}Edge]!`], [`${name}Edge`]: [`node: ${name}`], PageInfo: ["hasNextPage: Boolean!", "endCursor: String"] });
const PAGES = "first: Int, after: String";

async function load(address: URL, options?: Options) {
  let text = "";
  const summary = await importGraphql(address, new Export("https://example.org/x/", lines => { text += lines; }), options);
  const short = (term: string) => term.replace(/<[^>]*[#/]([^>#/]+)>/g, "$1");
  return { ...summary, leftOut: Object.fromEntries(summary.leftOut), lines: text.trim().split("\n").map(line => short(line.replace(/ \.$/, ""))) };
}
const refusal = async (address: URL, options?: Options) => {
  const error = await load(address, options).then(() => undefined, (error: unknown) => error);
  expect(error).toBeInstanceOf(Unusable);
  expect((error as Error).message).not.toContain("canary");
  return (error as Error).message;
};

test("pages, limits of the server and lists inside records are followed to their end", async () => {
  const shelves = Array.from({ length: 7 }, (_, i): Data => ({ __typename: "Shelf", id: `s${i}`, name: `Shelf ${i}` }));
  const boxes = Array.from({ length: 23 }, (_, i): Data => ({ __typename: "Box", id: i, title: `Box ${i}`, shelf: shelves[i < 12 ? 0 : i % 7] }));
  for (const shelf of shelves) shelf.boxes = pages(() => boxes.filter(box => box.shelf === shelf), 5);
  const { address, asked } = api({ interfaces: { Node: ["Shelf", "Box"] }, types: {
    Query: [`shelves(${PAGES}): ShelfConnection`, `allBoxes(${PAGES}): BoxConnection!`, "node(id: ID!): Node", "latestBoxes: [Box!]!"],
    Node: ["id: ID!"], Shelf: ["id: ID!", "name: String", `boxes(${PAGES}): BoxConnection!`], Box: ["id: Int!", "title: String!", "shelf: Shelf"], ...connection("Shelf"), ...connection("Box"),
  } }, { shelves: pages(() => shelves, 5), allBoxes: pages(() => boxes, 5), node: ({ id }: Data) => shelves.find(shelf => shelf.id === id), latestBoxes: () => boxes.slice(0, 2) });
  const { classes, records, links, leftOut, lines } = await load(address);
  // The shelf says which boxes it has, and each box says the same.
  expect({ classes, records, links, leftOut }).toEqual({ classes: 2, records: 30, links: 23, leftOut: {
    "lists of a class that was read from another list (latestBoxes)": 1, "fields that show the same links from the other end (Shelf.boxes)": 1 } });
  expect(lines).toContain("Box-22 Box_shelf Shelf-s1");
  expect(lines).toContain('Shelf-s6 label "Shelf 6"');
  expect(lines.filter(line => line.startsWith("Shelf_boxes"))).toEqual([]);
  // It found the limit by halving, and kept to it.
  const sizes = asked.flatMap(({ query }) => /list: \w+\(first: (\d+)/.exec(query)?.[1] ?? []);
  expect(sizes.slice(0, 7)).toEqual(["100", "50", "25", "13", "7", "4", "4"]);
  expect(asked.some(({ query, variables }) => query.includes("one: node(id: $key)") && variables.key === "s0" && variables.after === "c4")).toBe(true);
  // By this name APIs know the question for their types, and spare it their limits.
  expect(asked[0].query).toStartWith("query IntrospectionQuery { __schema {");
});

test("interfaces, unions, enums, small objects and types that refer to themselves keep their meaning", async () => {
  const ada: Data = { __typename: "Human", id: "h1", name: "Ada", height: 1.7, status: "ON_LEAVE", nicknames: ["A", "", null, "Countess"], likes: [], home: { city: "Turin", position: { x: 1 } }, extra: { shoe: 38, apiKey: "canary" }, born: "1990-02-30?" };
  const bolt: Data = { __typename: "Droid", id: "d1", name: null, primaryFunction: "Repairs", madeBy: ada, status: null, extra: "{\"password\": \"canary\", \"arms\": 2}" };
  const rust: Data = { __typename: "Rust", id: "r1", symbol: "Fe2O3" };
  Object.assign(ada, { friend: bolt, boss: ada, likes: [bolt, rust, null], built: "2026-12-30T10:00:00Z" });
  const { address } = api({
    interfaces: { Character: ["Human", "Droid"] }, unions: { Thing: ["Droid", "Rust"] }, enums: { Status: { ON_LEAVE: null, ACTIVE: "At work" } },
    about: { Human: "A person.", height: "In metres.", Character: "Anyone in the story." },
    types: {
      Query: ["characters: [Character!]!"], Character: ["id: ID!", "name: String"], Rust: ["id: ID!", "symbol: String"], Home: ["city: String", "position: Position"], Position: ["x: Int"],
      Human: ["id: ID!", "name: String!", "height: Float", "status: Status!", "nicknames: [String]", "friend: Character", "boss: Human", "likes: [Thing]", "home: Home", "extra: JSON", "born: Date", "built: DateTime"],
      Droid: ["id: ID!", "name: String", "primaryFunction: String", "madeBy: Human", "status: Status", "extra: JSONString"],
    },
  }, { characters: [ada, bolt] });
  const { classes, records, links, leftOut, lines } = await load(address);
  expect({ classes, records, links }).toEqual({ classes: 5, records: 3, links: 5 });
  for (const line of ['Human comment "A person."', 'Human_height comment "In metres."', "Human subClassOf Character", "Droid subClassOf Character", "Droid subClassOf Thing", "Rust subClassOf Thing", "Human_friend range Character",
    'Human-h1 label "Ada"', 'Human-h1 Human_height "1.7"^^double', 'Human-h1 Human_status "On leave"', 'Human-h1 Human_nicknames "A"', 'Human-h1 Human_nicknames "Countess"', 'Human-h1 Human_home_city "Turin"', 'Human_home_city label "Home city"',
    'Human-h1 Human_extra "{\\"shoe\\":38}"', 'Droid-d1 Droid_extra "{\\"arms\\":2}"', 'Human-h1 Human_built "2026-12-30T10:00:00Z"^^dateTime',
    // This is no date, so it stays text.
    'Human-h1 Human_born "1990-02-30?"', "Human-h1 Human_boss Human-h1", "Human-h1 Human_friend Droid-d1", "Human-h1 Human_likes Rust-r1", "Droid-d1 Droid_madeBy Human-h1",
    'Droid-d1 label "Droid d1"', 'Rust-r1 label "Fe2O3"']) expect(lines).toContain(line);
  expect(leftOut).toEqual({ "classes that the API doesn't list. Records that nothing links to are missing (Rust)": 1 });
  expect(lines.join("\n")).not.toContain("canary");
});

test("what can't be read is counted and named, and the rest is there", async () => {
  const lab: Data = { id: 1, name: "Main lab" };
  const people = Array.from({ length: 5 }, (_, i): Data => ({ id: i, name: `P${i}`, email: "canary", lab, sessionId: "canary", secretionLevel: i, reach: () => { if (i === 3) throw new Error("canary"); return i; } }));
  const { address } = api({ types: {
    Query: ["people: [Person]", "visitors(limit: Int, offset: Int): [Visitor]", `secretsOfOthers(${PAGES}): NoteConnection`, `logs(${PAGES}): LogConnection`, "search(text: String!): [Person]", "sizes: [Size]", "tokens: [ApiToken]"],
    Person: ["id: Int!", "name: String", "email: String", "sessionId: String", "secretionLevel: Int", "reach: Int", "lab: Lab", "notes: [Note]", "photo(size: Int!): String", "sizes: [Size]"],
    Lab: ["id: Int!", "name: String", "people: [Person]"], Note: ["id: ID!", "text: String"], Size: ["cm: Int"], Visitor: ["id: ID!", "code: String"], Log: ["id: ID!", "at: DateTime"], ApiToken: ["id: ID!", "value: String"], ...connection("Note"), ...connection("Log"),
  } }, {
    people: [...people, null], visitors: ({ limit, offset }: Data) => Array.from({ length: 9 }, (_, i) => ({ id: `v${i}`, code: `V-${i}` })).slice(offset as number, (offset as number) + Math.min(limit as number, 4)),
    secretsOfOthers: () => { throw new Error("canary: You do not have permission"); }, search: () => { throw new Error(); },
    logs: ({ first = 0, after }: Data) => { if (after) throw new Error("canary"); return { pageInfo: { hasNextPage: true, endCursor: "x" }, edges: Array.from({ length: Math.min(first as number, 100) }, (_, i) => ({ node: { id: `l${i}` } })) }; },
  });
  const { records, leftOut, lines } = await load(address);
  expect(lines.join("\n")).not.toContain("canary");
  expect(lines).toContain('Person-2 Person_secretionLevel "2"^^integer');
  expect(lines).toContain('Visitor-v8 label "V-8"');
  expect(lines).not.toContain('Visitor-v8 identifier "V-8"');
  expect(lines).toContain("Person-4 Person_lab Lab-1");
  expect(lines).toContain('Lab-1 label "Main lab"');
  expect(records).toBe(5 + 9 + 1 + 100);
  expect(leftOut).toEqual({
    "classes whose names sound private (ApiToken)": 1, "lists that need an argument (search)": 1, "lists of things without an id (sizes, Person.sizes)": 2,
    "fields whose names sound private (Person.email, Person.sessionId)": 2, "fields that need an argument (Person.photo)": 1, "classes that the API doesn't list. Records that nothing links to are missing (Lab)": 1,
    "values that the API returned an error for": 1, "records that the API left empty": 1, "lists that the API refused (secretsOfOthers)": 1, "lists that the API broke off, so that records are missing (logs)": 1,
  });
});

test("a record that is only mentioned keeps its name, and both ends of a link stay if they differ", async () => {
  const [anna, ben, cleo] = ["Anna", "Ben", "Cleo"].map((name, i): Data => ({ id: i, name }));
  const team: Data = { id: "t", name: "Team", members: [anna, ben], lead: anna };
  Object.assign(anna, { leads: team }); Object.assign(ben, { leads: null }); Object.assign(cleo, { leads: null, boss: { id: 9, name: "Dora" } });
  const { address } = api({ types: { Query: ["teams: [Team]", "people: [Person]"], Team: ["id: ID!", "name: String", "members: [Person]", "lead: Person"], Person: ["id: Int!", "name: String", "leads: Team", "boss: Person"] } }, { teams: [team], people: [anna, ben, cleo] });
  const { records, links, lines, leftOut } = await load(address);
  // Team.lead and Person.leads could be one link seen from two sides. A single one proves nothing.
  expect({ records, links }).toEqual({ records: 5, links: 5 });
  expect(lines).toContain('Person-9 label "Dora"');
  expect(lines).toContain("Team-t Team_members Person-1");
  expect(leftOut).toEqual({ "records that the API mentions and doesn't list. Only their names are there": 1 });
});

test("the best name and the best code are taken, whatever comes first", async () => {
  const { address } = api({ types: { Query: ["genes: [Gene]", "markers: [Marker]"], Gene: ["id: ID!", "symbol: String", "slug: String", "accession: String", "name: String"], Marker: ["id: ID!", "markerName: String", "slug: String"] } },
    { genes: [{ id: 1, symbol: "CD4", slug: "cd4-gene", accession: "G-4", name: "CD4 molecule" }, { id: 2, symbol: "CD8A", slug: "cd8a" }], markers: [{ id: "TWFya2VyOjM=" }, { id: 4, markerName: "CD4", slug: "cd4" }] });
  const { lines } = await load(address);
  for (const line of ['Gene-1 label "CD4 molecule"', 'Gene-1 identifier "G-4"', 'Gene-1 Gene_symbol "CD4"', 'Gene-2 label "CD8A"', 'Marker-4 label "CD4"', 'Marker-4 identifier "cd4"',
    // Relay hides "Marker:3" in this id.
    'Marker-TWFya2VyOjM%3D label "Marker 3"']) expect(lines).toContain(line);
});

test("a type without a field called id is told apart by the one that is declared as its ID", async () => {
  const cities = Array.from({ length: 3 }, (_, i): Data => ({ name: `City ${i}` }));
  const { address, asked } = api({ types: { Query: ["countries: [Country!]!", "country(code: ID!): Country", "cities(page: Int): CityPage"], Country: ["name: String!", "code: ID!", `cities(${PAGES}): CityConnection`, "capital: City"], City: ["ref: ID!", "name: String"], CityPage: ["results: [City]", "count: Int"], ...connection("City") } },
    { countries: [{ code: "NL", name: "Netherlands", capital: { ref: "c0", name: "City 0" }, cities: pages(() => cities.map((city, i) => ({ ...city, ref: `c${i}` })), 2) }], country: ({ code }: Data) => code === "NL" ? { cities: pages(() => cities.map((city, i) => ({ ...city, ref: `c${i}` })), 2) } : null });
  const { records, links, lines, leftOut } = await load(address);
  expect({ records, links }).toEqual({ records: 4, links: 4 });
  for (const line of ['Country-NL label "Netherlands"', 'Country-NL identifier "NL"', "Country-NL Country_cities City-c2"]) expect(lines).toContain(line);
  expect(asked.at(-1)).toMatchObject({ variables: { key: "NL", after: "c2" } });
  expect(leftOut).toEqual({ "lists in pages of a kind that Procyon doesn't know (cities)": 1, "classes that the API doesn't list. Records that nothing links to are missing (City)": 1 });
});

test("a list inside a record that always fails costs a few questions once, and then only that list", async () => {
  const things = Array.from({ length: 250 }, (_, i): Data => ({ id: i, name: `T${i}`, parts: () => { throw new Error("canary"); } }));
  const { address, asked } = api({ types: { Query: [`things(${PAGES}): ThingConnection`, "parts: [Part]"], Thing: ["id: Int!", "name: String", `parts(${PAGES}): PartConnection`], Part: ["id: ID!"], ...connection("Thing"), ...connection("Part") } }, { things: pages(() => things), parts: [{ id: 1 }] });
  const { records, leftOut } = await load(address);
  expect(records).toBe(251);
  expect(leftOut).toEqual({ "values that the API returned an error for": 250 });
  // Its types, eight sizes for the first page, two more pages, and the parts.
  expect(asked).toHaveLength(1 + 8 + 2 + 1);
});

test("only the classes and private fields that someone names", async () => {
  const { address, asked } = api({ types: { Query: ["antibodyTypes: [AntibodyType]", "supplierTypes: [SupplierType]"], AntibodyType: ["id: ID!", "name: String", "supplier: SupplierType"], SupplierType: ["id: ID!", "name: String", "contactEmail: String"] } },
    { antibodyTypes: [{ id: 1, name: "A", supplier: { id: 2, name: "S" } }], supplierTypes: [{ id: 2, name: "S", contactEmail: "s@example.org" }] });
  const one = await load(address, { only: ["antibody"] });
  expect(one).toMatchObject({ classes: 1, records: 1, links: 0, leftOut: { "fields that lead to classes that are left out (AntibodyType.supplier)": 1 } });
  // Every type ends in "Type" here, so that says nothing.
  expect(one.lines).toContain('AntibodyType label "Antibody"');
  expect(asked.some(({ query }) => /supplier|contactEmail/i.test(query))).toBe(false);
  const all = await load(address, { also: ["SupplierType.contactEmail"] });
  expect(all.lines).toContain('SupplierType-2 SupplierType_contactEmail "s@example.org"');
  expect(await refusal(address, { only: ["Marker"] })).toBe("This API has no class Marker. It has AntibodyType, SupplierType");
});

describe("a mutation", () => {
  test("is never sent, not even if the API's own names would smuggle one in", async () => {
    let changes = 0;
    const evil = "name } } mutation { wipe { id";
    const { address, asked } = api({ types: { Query: ["things: [Thing]", `${evil}: [Thing]`, "mutation: [Thing]"], Mutation: ["wipe: Thing", "things: [Thing]"], Thing: ["id: ID!", "name: String", `${evil}: String`, "subscription: String"], [evil]: ["id: ID!"] } },
      { things: [{ id: 1, name: "One", subscription: "monthly" }], mutation: [{ id: 2, name: "Two" }], wipe: () => { changes++; } });
    const { lines } = await load(address);
    // A field may be called what it likes.
    expect(lines).toContain('Thing-1 Thing_subscription "monthly"');
    expect(asked.length).toBeGreaterThan(1);
    for (const { query } of asked) {
      expect(query).toStartWith("query ");
      expect(isOneQuery(query)).toBe(true);
      expect(query).not.toContain("wipe");
    }
    expect(changes).toBe(0);
  });

  test("doesn't pass for a query in any disguise", () => {
    for (const document of ["query { a }", "query ($first: Int) { list: a(first: $first) { ... on B { c } } }"]) expect(isOneQuery(document)).toBe(true);
    for (const document of ["mutation { wipe }", "subscription { a }", "{ a }", "query { a } mutation { wipe }", "query { a } query { b }", "mutation { wipe } query { a }", " mutation { wipe }", "query { a }\nmutation { wipe }",
      "query { a } }", "query { a", "query { a # } \n mutation { wipe }", 'query { a(b: "}") } mutation { wipe }', "query A { a } fragment B on C { d }", "queryX { a }", "query { a @include(if: $b) }", ""]) expect([document, isOneQuery(document)]).toEqual([document, false]);
  });
});

describe("the connection", () => {
  const small: [Schema, Data] = [{ types: { Query: ["things: [Thing]"], Thing: ["id: ID!", "name: String"] } }, { things: [{ id: 1, name: "One" }] }];

  test("carries the headers that someone gives, and refuses what isn't safe", async () => {
    const { address, asked } = api(...small);
    await load(address, { headers: { Authorization: "Bearer canary" } });
    expect(asked.every(({ headers }) => headers.get("authorization") === "Bearer canary")).toBe(true);
    expect(await refusal(new URL("http://api.example.org/graphql"))).toContain("https://");
    expect(await refusal(new URL("http://127.0.0.1.example.org/graphql"))).toContain("https://");
    expect(await refusal(new URL("https://reader:canary@api.example.org/graphql"))).toContain("--headers FILE");
    expect(await refusal(new URL("http://127.0.0.1:1/graphql"))).toContain("can't be reached (ECONNREFUSED)");
  });

  test("never follows the API to another address, where the headers would go too", async () => {
    const other = api(...small);
    const { address } = api(...small, () => Response.redirect(other.address.href + "?token=canary", 307));
    expect(await refusal(address, { headers: { authorization: "canary" } })).toBe(`The API sends us on to ${other.address.href}. If you trust that address, use it instead`);
    expect(other.asked).toEqual([]);
  });

  test("says what to do when there is no answer to work with", async () => {
    const answer = async (response: () => Response) => refusal(api(...small, response).address);
    expect(await answer(() => new Response("canary", { status: 401 }))).toContain("sign in");
    expect(await answer(() => new Response("canary", { status: 403 }))).toContain("sign in");
    expect(await answer(() => Response.json({ data: null, errors: [{ message: "canary: Authentication credentials were not provided" }] }))).toContain("sign in");
    expect(await answer(() => new Response("<html>canary</html>"))).toBe("This address doesn't answer like a GraphQL API (200)");
    expect(await answer(() => new Response("canary", { status: 404 }))).toBe("This address doesn't answer like a GraphQL API (404)");
    expect(await answer(() => Response.json({ errors: [{ message: "canary" }] }, { status: 400 }))).toBe("This API doesn't answer questions about its types");
    const closed = api(...small, ({ query }) => query.includes("__schema") ? Response.json({ errors: [{ message: "Cannot query canary" }] }, { status: 400 }) : undefined);
    expect(await refusal(closed.address)).toContain("introspection is switched off");
    expect(await refusal(api({ types: { Query: ["me: Thing", "size: Int", "things(page: Int): Things", "find(text: String!): [Thing]"], Things: ["results: [Thing]"], Thing: ["id: ID!"] } }, {}).address))
      .toBe("This API has no list of records that Procyon can read. It has 1 lists in pages of a kind that Procyon doesn't know (things). It has 1 lists that need an argument (find)");
    expect(await refusal(api(small[0], { things: () => { throw new Error("canary"); } }).address)).toContain("refused every list");
  });

  test("waits for a busy server, tries again when a connection breaks, and asks for less when an answer takes too long", async () => {
    const waited = spyOn(Bun, "sleep").mockResolvedValue();
    const busy = api(...small, (_, count) => count % 3 ? new Response("", { status: 429, headers: count === 1 ? { "retry-after": "7" } : {} }) : undefined);
    expect((await load(busy.address)).records).toBe(1);
    expect(waited.mock.calls).toEqual([[7000], [2000], [1000], [2000]]);
    const torn = () => new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(9)); controller.error(); } }));
    expect((await load(api(...small, (_, count) => count === 2 ? torn() : undefined).address)).records).toBe(1);
    expect(await refusal(api(...small, (_, count) => count > 1 ? torn() : undefined).address)).toBe("The connection to the API broke off");
    waited.mockRestore();

    const slow = api({ types: { Query: [`things(${PAGES}): ThingConnection`], Thing: ["id: ID!", "name: String"], ...connection("Thing") } }, { things: pages(() => [{ id: 1, name: "One" }]) }, ({ query }) => {
      if (Number(/first: (\d+)/.exec(query)?.[1] ?? 0) > 50) return new Response(new ReadableStream({ start() {} }));
    });
    const { timeout } = AbortSignal;
    const patience = spyOn(AbortSignal, "timeout").mockImplementation(() => timeout.call(AbortSignal, 100));
    expect((await load(slow.address)).records).toBe(1);
    expect(slow.asked).toHaveLength(3);
    patience.mockRestore();
  });

  test("notices when there is more, but no way to get it", async () => {
    const things = () => ({ pageInfo: { hasNextPage: true, endCursor: null }, edges: [{ node: { id: 1, parts: { pageInfo: { hasNextPage: true, endCursor: "x" }, edges: [{ node: { id: 2 } }] } } }] });
    const { address } = api({ types: { Query: [`things(${PAGES}): ThingConnection`, "parts: [Part]"], Thing: ["id: ID!", `parts(${PAGES}): PartConnection`], Part: ["id: ID!"], ...connection("Thing"), ...connection("Part") } }, { things, parts: [{ id: 2 }, { id: 3 }] });
    expect(await load(address)).toMatchObject({ records: 3, links: 1, leftOut: { "lists that the API broke off, so that records are missing (things)": 1, "records with more links than the API gives at once (Thing.parts)": 1 } });
  });

  test("gives up an answer without end", async () => {
    const endless = () => new Response(new ReadableStream({ pull(controller) { controller.enqueue(new Uint8Array(4 * 1024 * 1024).fill(32)); } }));
    const { address } = api({ types: { Query: [`things(${PAGES}): ThingConnection`], Thing: ["id: ID!"], ...connection("Thing") } }, { things: pages(() => [{ id: 1 }]) }, ({ query }) => query.includes("first: 100") ? endless() : undefined);
    expect((await load(address)).records).toBe(1);
  });
});

/** The API of examples/django-lab, if the environment that its README describes is there. */
const lab = join(import.meta.dir, "../examples/django-lab"), python = join(lab, ".venv/bin/python");
describe.skipIf(!existsSync(python))("the example lab, which Graphene serves", () => {
  const SERVE = `
import os, sys
os.environ["DJANGO_SETTINGS_MODULE"] = "project.settings"
from django.conf import settings
settings.DATABASES = {"default": {"ENGINE": "django.db.backends.sqlite3", "NAME": sys.argv[1]}}
import django
django.setup()
from django.core.management import call_command
from django.core.wsgi import get_wsgi_application
from wsgiref.simple_server import WSGIRequestHandler, make_server
call_command("migrate", verbosity=0)
call_command("load_example", stdout=sys.stderr)
call_command("procyon_export", "lab", base="https://example.org/x/", output=__import__("pathlib").Path(sys.argv[1] + ".nt"), stderr=sys.stderr)
WSGIRequestHandler.log_message = lambda *_: None
server = make_server("127.0.0.1", 0, get_wsgi_application())
print(server.server_port, flush=True)
server.serve_forever()
`;

  test("gives the same records and links through its API as the export from inside", async () => {
    const folder = mkdtempSync(join(tmpdir(), "procyon-graphql-")), file = join(folder, "lab.sqlite3");
    const server = Bun.spawn([python, "-c", SERVE, file], { cwd: lab, stdio: ["ignore", "pipe", "ignore"] });
    try {
      let port = "";
      for await (const part of server.stdout as unknown as AsyncIterable<Uint8Array>) if ((port += Buffer.from(part).toString()).includes("\n")) break;
      const { classes, records, links, lines, leftOut } = await load(new URL(`http://127.0.0.1:${port.trim()}/graphql`));
      expect({ classes, records, links }).toEqual({ classes: 11, records: 269, links: 483 });
      expect(Object.keys(leftOut)).toEqual([expect.stringContaining("fields that show the same links from the other end")]);
      for (const line of ['CellType_lineage label "Lineage"', 'Marker-27 label "FcεRI"', 'Marker-27 identifier "FCER1A"', 'Marker-27 altLabel "High-affinity IgE receptor"']) expect(lines).toContain(line);
      expect(lines.some(line => line.endsWith('Antibody_isotype "IgG2a"'))).toBe(true);
      expect(lines.join("\n")).not.toContain("orders@");

      // The export has a few links more, because the API doesn't lead from an experiment straight to its antibodies.
      const inside = (await Bun.file(file + ".nt").text()).split("\n");
      const node = (address: string) => { const [, type, key] = /\/id\/(\w+)-(.+)$/.exec(address)!; return `${type} ${/^\d+$/.test(key) ? key : Buffer.from(decodeURIComponent(key), "base64").toString().split(":")[1]}`; };
      const pairs = (lines: string[]) => new Set(lines.flatMap(line => { const [, from, to] = /^<([^>]*\/id\/[^>]*)> <[^>]*> <([^>]*\/id\/[^>]*)> \.$/.exec(line) ?? []; return from ? [[node(from), node(to)].sort().join(" – ")] : []; }));
      let text = "";
      await importGraphql(new URL(`http://127.0.0.1:${port.trim()}/graphql`), new Export("https://example.org/x/", lines => { text += lines; }));
      const [api, django] = [pairs(text.split("\n")), pairs(inside)];
      expect([...api].filter(pair => !django.has(pair))).toEqual([]);
      expect([...django].filter(pair => !api.has(pair) && !/^Antibody \d+ – Experiment/.test(pair))).toEqual([]);
    } finally {
      server.kill();
      await server.exited;
      rmSync(folder, { recursive: true });
    }
  }, 30_000);
});
