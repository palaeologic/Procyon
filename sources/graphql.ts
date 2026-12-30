/**
 * Reads what a GraphQL API lists, and writes it with `Export`. The API describes its own types, and
 * every question here is made from that description. Only queries are ever sent.
 */
import { readFileSync } from "node:fs";
import { Unusable } from "../server/releases.ts";
import type { Tables } from "./csv.ts";
import type { Datatype, Export } from "./export.ts";
import { snake, soundsPrivate } from "./private.ts";
import { words } from "./sql/guess.ts";
import { datatypeOf, type Type as Form } from "./sql/structure.ts";
import { literal } from "./sql/values.ts";

/** Records to ask for at once, at first. If the API finds that too many, half as many, and so on. */
const PAGE = 100;
/** Milliseconds that one answer may take, and bytes that it may have. */
const PATIENCE = 60_000, LARGEST = 64 * 1024 * 1024;

const SIGN_IN = "The API wants you to sign in. Put the header that it needs into a file and add --headers FILE. docs/graphql-import.md shows how";

export interface Options {
  /** Sent with every query, and never shown. */
  headers?: Record<string, string>;
  /** Classes to read, instead of all. */
  only?: string[];
  /** Fields such as `Supplier.contactEmail`, to read although their names sound private. */
  also?: string[];
}

/** Reads everything that the API lists. What it can't get, it counts and names. */
export async function importGraphql(address: URL, to: Export, { headers = {}, only, also = [] }: Options = {}): Promise<Tables> {
  const api = new API(address, headers);
  const plan = new Plan(await types(api), only, also);
  return new Reading(api, plan, to).everything();
}

/** `lab=https://lab.example.org/graphql` gives the API a name. Without one, it is called after its host. */
export function parseApi(text: string): { address: URL; title: string; base: string } {
  const [, given, rest] = /^(?:([\w-]+)=)?(.*)$/s.exec(text)!;
  const address = URL.parse(rest);
  if (!address) throw new Unusable("The address of the API can't be read");
  return { address, title: given ? words(given) : `API at ${address.hostname}`, base: `https://example.org/${given ?? address.hostname}/` };
}

/** What tells the API who asks. Everyone who uses this computer could read it on the command line, so it comes from a file or a variable. */
export function readHeaders(file?: string): Record<string, string> {
  const { GRAPHQL_AUTHORIZATION: authorization } = process.env;
  const headers: Record<string, string> = authorization ? { authorization } : {};
  let text: string;
  try { text = file ? readFileSync(file, "utf8") : ""; } catch { throw new Unusable("The file that --headers names can't be read"); }
  for (const line of text.split(/\r?\n/).filter(line => line.trim())) {
    const [, name, value] = /^([\w-]+):\s*(\S.*?)\s*$/.exec(line) ?? [];
    if (!name) throw new Unusable("Each line of the file with headers has to be a name, a colon and a value, such as Authorization: Bearer 1234");
    headers[name.toLowerCase()] = value;
  }
  return headers;
}

// Asking

type Data = Record<string, unknown>;
type Variables = Record<string, { type: string; value: unknown }>;

/** The API gave no answer to one query. Asking for less may help. */
class Refused extends Error {
  constructor(readonly wantsSignIn = false) { super("The API refused a query"); }
}

class API {
  constructor(private readonly address: URL, private readonly headers: Record<string, string>) {
    const isHere = /^(localhost|127(\.\d+){3}|\[::1\])$/.test(address.hostname);
    if (address.protocol !== "https:" && !(address.protocol === "http:" && isHere)) throw new Unusable("The address of an API on another computer has to start with https://");
    if (address.username || address.password) throw new Unusable("Don't put a password into the address, where others on this computer can read it. Use --headers FILE");
  }

  /** The answer to one query, and how many errors came with it. */
  async ask(selection: string, variables: Variables = {}): Promise<{ data: Data; errors: number }> {
    const given = Object.entries(variables);
    const query = `query ${given.length ? `(${given.map(([name, { type }]) => `$${name}: ${type}`).join(", ")}) ` : ""}{ ${selection} }`;
    // The only place where anything is sent.
    if (!isOneQuery(query)) throw new Error("Only a query may be sent");
    const { data, errors } = await this.send(JSON.stringify({ query, variables: Object.fromEntries(given.map(([name, { value }]) => [name, value])) }));
    const problems = Array.isArray(errors) ? errors as { message?: unknown; extensions?: { code?: unknown } }[] : [];
    if (!isObject(data) || problems.length && Object.values(data).every(value => value === null)) {
      throw new Refused(problems.some(({ message, extensions }) => /unauth|forbidden|permission|credential|log(ged)? ?in|sign(ed)? ?in/i.test(`${String(message)} ${String(extensions?.code)}`)));
    }
    return { data, errors: problems.length };
  }

  private async send(body: string): Promise<Data> {
    for (let attempt = 0; ; attempt++) {
      let response: Response, text: string;
      try {
        response = await fetch(this.address, {
          method: "POST", body, redirect: "manual", signal: AbortSignal.timeout(PATIENCE),
          headers: { ...this.headers, accept: "application/json", "content-type": "application/json" },
        });
        text = await read(response);
      } catch (error) {
        if (error instanceof Refused || (error as Error).name === "TimeoutError") throw new Refused();
        const { code } = error as { code?: unknown };
        throw new Unusable(`The API can't be reached${typeof code === "string" ? ` (${code})` : ""}`);
      }
      const { status } = response;
      if ([429, 502, 503, 504].includes(status) && attempt < 3) {
        const wait = /^\d+$/.exec(response.headers.get("retry-after") ?? "")?.[0] ?? 2 ** attempt;
        await Bun.sleep(Math.min(Number(wait), 60) * 1000);
        continue;
      }
      if (status >= 300 && status < 400) {
        const next = URL.parse(response.headers.get("location") ?? "", this.address);
        throw new Unusable(`The API sends us on to ${next ? next.origin + next.pathname : "another address"}. If you trust that address, use it instead`);
      }
      if (status === 401 || status === 403) throw new Unusable(SIGN_IN);
      let reply: unknown;
      try { reply = JSON.parse(text); } catch { reply = undefined; }
      if (isObject(reply) && ("data" in reply || "errors" in reply)) return reply;
      if (status >= 500 || status === 429) throw new Refused();
      throw new Unusable(`This address doesn't answer like a GraphQL API (${status})`);
    }
  }
}

/** The text of an answer, unless there is too much of it. */
async function read(response: Response): Promise<string> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of (response.body ?? []) as unknown as AsyncIterable<Uint8Array>) {
    size += part.length;
    if (size > LARGEST) throw new Refused();
    parts.push(part);
  }
  return Buffer.concat(parts).toString("utf8");
}

/** Whether a document is one query and nothing else. Quotes and comments, which could hide something, aren't needed here. */
export function isOneQuery(document: string): boolean {
  if (!/^query [\w\s(){}[\]:,$!.]+$/.test(document)) return false;
  let depth = 0;
  for (let i = 0; i < document.length; i++) {
    if (document[i] === "{") depth++;
    if (document[i] === "}" && --depth <= 0) return depth === 0 && i === document.length - 1;
  }
  return false;
}

const isObject = (value: unknown): value is Data => typeof value === "object" && value !== null && !Array.isArray(value);

// The types of the API

interface Ref { kind: string; name: string | null; ofType?: Ref | null }
interface Argument { name: string; type: Ref; defaultValue: string | null }
interface Field { name: string; description: string | null; type: Ref; args: Argument[] }
interface Type {
  kind: string; name: string; description: string | null; fields: Field[] | null;
  possibleTypes: { name: string }[] | null; enumValues: { name: string; description: string | null }[] | null;
}
interface Types { all: Map<string, Type>; query: Type }

const REF = "kind name ofType { kind name ofType { kind name ofType { kind name ofType { kind name } } } }";
const DESCRIPTION = `__schema {
  queryType { name } mutationType { name } subscriptionType { name }
  types {
    kind name description possibleTypes { name } enumValues { name description }
    fields { name description type { ${REF} } args { name defaultValue type { ${REF} } } }
  }
}`;

async function types(api: API): Promise<Types> {
  let schema: { queryType: { name: string }; types: Type[] } & Record<"mutationType" | "subscriptionType", { name: string } | null>;
  try {
    schema = (await api.ask(DESCRIPTION)).data.__schema as typeof schema;
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    if (error.wantsSignIn) throw new Unusable(SIGN_IN);
    const works = await api.ask("__typename").then(() => true, () => false);
    throw new Unusable(works ? "This API answers, but it doesn't describe its types, because introspection is switched off. Ask whoever runs it to allow that for you"
      : "This API doesn't answer questions about its types");
  }
  // Names become part of queries, so nothing else than a name may get through.
  const isName = ({ name }: { name: string }) => /^(?!__)[A-Za-z_]\w*$/.test(name);
  const all = new Map(schema.types.filter(isName).map(type => [type.name, { ...type, fields: type.fields?.filter(isName) ?? null }]));
  for (const other of [schema.mutationType, schema.subscriptionType]) if (other) all.delete(other.name);
  const query = all.get(schema.queryType.name);
  if (!query?.fields) throw new Unusable("This API has nothing to read");
  all.delete(query.name);
  return { all, query };
}

/** What a field leads to, once lists and pages are taken apart. */
interface Shape { type: Type; many: boolean; pages?: "edges" | "nodes" }

const isNeeded = ({ type, defaultValue }: Argument) => type.kind === "NON_NULL" && defaultValue === null;
/** The way a type is written in a query, such as `[ID!]`. */
const written = ({ kind, name, ofType }: Ref): string => kind === "NON_NULL" ? `${written(ofType!)}!` : kind === "LIST" ? `[${written(ofType!)}]` : name!;

// The plan

/** One attribute: where it is in an answer, and how to write what is there. */
interface Attribute { name: string; path: string[]; label: string; description?: string; form: Form; read: (value: unknown) => string[]; iri: string }
interface Link { from: Kind; field: Field; alias: string; shape: Shape; to: Kind[]; ends: Map<string, Set<string>>; cut: number }
interface List { field: Field; shape: Shape; kinds: Kind[] }
/** A class: a type whose records have an `id`. `whole` asks for all of its attributes, and `short` only for what names a record. */
interface Kind {
  type: Type; label: string; iri: string; id: string; short: string; whole: string;
  attributes: Attribute[]; names: Attribute[]; code?: Attribute; about?: Attribute; links: Link[]; list?: List;
}

const NAMES = ["name", "title", "label", "displayname", "fullname", "longname", "shortname", "symbol"];
const CODES = /(^|_)(accession|barcode|code|identifier|reference|sku|slug|symbol)(_|$)|(catalogu?e?|inventory|serial)_(number|no)$/;
const OTHER_NAMES = ["aliases", "alternativenames", "alsoknownas", "othernames", "synonyms"];
const FORMS: [RegExp, Form][] = [
  [/^(big|long|short)?int(eger|\d+)?$|^long$/i, "integer"], [/^float\d*$|^double$/i, "double"], [/^bool(ean)?$/i, "boolean"], [/^(big)?decimal$|^numeric$/i, "decimal"],
  [/^(iso8601)?date$/i, "date"], [/^(iso8601)?date_?time(tz|offset|iso)?$|^timestamp(tz)?$/i, "dateTime"], [/^time$/i, "time"],
];
const squash = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "");
/** Endings that some projects give to every type. Only if all have one is it no part of the name. */
const ENDING = /(ObjectType|Object|Type|Node)$/;
/** Whether a field is called after a type: `antibodies` after Antibody or AntibodyNode. */
const isPlural = (field: string, type: string) => [type, type.replace(ENDING, "")].map(squash).some(one => [one, one + "s", one + "es", one.replace(/y$/, "ies")].includes(squash(field)));

/** Decides what to read: which types are classes, which list gives their records, and what their fields become. */
class Plan {
  readonly kinds: Kind[] = [];
  readonly lists: List[] = [];
  readonly left = new Map<string, { count: number; names: Set<string> }>();
  private aliases = 0;
  private readonly byName = new Map<string, Kind>();

  constructor(private readonly types: Types, only: string[] | undefined, private readonly also: string[]) {
    const all = [...types.all.values()].filter(type => type.kind === "OBJECT" && type.fields!.some(field => field.name === "id" && !field.args.some(isNeeded) && this.shape(field)?.type.fields === null));
    const isShared = all.length > 1 && all.every(({ name }) => ENDING.test(name) && name.replace(ENDING, ""));
    const label = ({ name }: Type) => words(isShared ? name.replace(ENDING, "") : name);
    const isMeant = (type: Type) => (name: string) => [type.name, label(type)].some(one => squash(one) === squash(name));
    const unknown = only?.find(name => !all.some(type => isMeant(type)(name)));
    if (unknown !== undefined) throw new Unusable(`This API has no class ${unknown}. It has ${all.map(({ name }) => name).join(", ")}`);
    for (const type of all) {
      if (only && !only.some(isMeant(type))) continue;
      if (!only && soundsPrivate(type.name)) {
        this.leave("classes whose names sound private", type.name);
        continue;
      }
      this.byName.set(type.name, { type, label: label(type), iri: "", id: this.alias(), short: "", whole: "", attributes: [], names: [], links: [] });
    }
    this.findLists();
    const listed = [...this.byName.values()].filter(({ list }) => list);
    if (!listed.length) throw new Unusable("This API has no list of records that can be read without further information");
    for (const kind of listed) this.fill(kind, true);
    // A class without a list of its own is read where others link to it, but no further.
    const linked = new Set(listed.flatMap(({ links }) => links.flatMap(({ to }) => to)).filter(({ list }) => !list));
    for (const kind of linked) {
      this.fill(kind, false);
      this.leave("classes that the API doesn't list. Records that nothing links to are missing", kind.type.name);
    }
    this.kinds.push(...listed, ...linked);
  }

  leave(reason: string, name?: string, count = 1) {
    const entry = this.left.get(reason) ?? { count: 0, names: new Set() };
    entry.count += count;
    if (name) entry.names.add(name);
    this.left.set(reason, entry);
  }

  kind(name: unknown): Kind | undefined {
    return typeof name === "string" ? this.byName.get(name) : undefined;
  }

  /** Undefined for a type that the API doesn't describe. */
  shape(field: Field): Shape | undefined {
    let ref: Ref | null | undefined = field.type, many = false;
    for (; ref?.ofType; ref = ref.ofType) many ||= ref.kind === "LIST";
    const type = this.types.all.get(ref?.name ?? "") ?? (ref?.kind === "SCALAR" ? { kind: "SCALAR", name: ref.name!, description: null, fields: null, possibleTypes: null, enumValues: null } : undefined);
    if (!type) return undefined;
    // Relay hands out long lists in pages: `edges { node { … } }`. Others leave the edges out.
    const inside = (type: Type, name: string) => type.fields?.find(one => one.name === name);
    const edges = inside(type, "pageInfo") && inside(type, "edges"), nodes = inside(type, "pageInfo") && inside(type, "nodes");
    const node = edges && inside(this.shape(edges)?.type ?? type, "node") || nodes;
    const found = node && this.shape(node);
    return found ? { type: found.type, many: true, pages: node === nodes ? "nodes" : "edges" } : { type, many };
  }

  /** The classes that a field can lead to. Several for an interface or a union. */
  members(type: Type): Kind[] {
    return (type.possibleTypes ?? [type]).flatMap(({ name }) => this.byName.get(name) ?? []);
  }

  /** A way to ask for one record by its id, such as `node(id: …)` or `antibody(id: …)`. */
  single(type: Type): Field | undefined {
    return this.types.query.fields!.find(field => {
      const shape = this.shape(field);
      return shape && !shape.many && (shape.type === type || shape.type.possibleTypes?.some(({ name }) => name === type.name))
        && field.args.some(({ name }) => name === "id") && field.args.every(arg => arg.name === "id" || !isNeeded(arg));
    });
  }

  private alias = () => `a${this.aliases++}`;

  /** The best list for each class: its own before a mixed one, one that is called like it, and pages before a whole list. */
  private findLists() {
    const lists = this.types.query.fields!.flatMap((field): List[] => {
      const shape = this.shape(field);
      if (!shape?.many || !shape.type.fields && !shape.type.possibleTypes) return [];
      if (field.args.some(arg => isNeeded(arg) && !(shape.pages && arg.name === "first"))) {
        this.leave("lists that need an argument", field.name);
        return [];
      }
      const kinds = this.members(shape.type);
      if (!kinds.length && shape.type.kind === "OBJECT" && !this.hasId(shape.type)) this.leave("lists of things without an id", field.name);
      return kinds.length ? [{ field, shape, kinds }] : [];
    });
    for (const kind of this.byName.values()) {
      const isNamedSo = ({ field }: List) => isPlural(field.name.replace(/^(all|list|get)(?=[A-Z_])|(Connection|List)$/g, ""), kind.type.name);
      const rank = (list: List) => [list.shape.type !== kind.type, !isNamedSo(list), !list.shape.pages].map(Number).join("");
      const own = lists.filter(({ kinds }) => kinds.includes(kind)).sort((a, b) => rank(a) < rank(b) ? -1 : rank(a) > rank(b) ? 1 : 0);
      kind.list = own[0];
      for (const { field, shape } of own.slice(1)) if (shape.type === kind.type) this.leave("lists of a class that was read from another list", field.name);
    }
    this.lists.push(...lists.filter(list => [...this.byName.values()].some(kind => kind.list === list)));
    for (const list of this.lists) list.kinds = list.kinds.filter(kind => kind.list === list);
  }

  private hasId(type: Type) {
    return !!type.fields?.some(({ name }) => name === "id");
  }

  /** Sorts out what the fields of a class become. */
  private fill(kind: Kind, withLinks: boolean) {
    const asked = [`${kind.id}: id`], naming = [...asked];
    for (const field of kind.type.fields!) {
      const name = `${kind.type.name}.${field.name}`, shape = this.shape(field);
      if (field.name === "id" || !shape) continue;
      if (soundsPrivate(field.name) && !this.also.includes(name)) {
        this.leave("fields whose names sound private", name);
        continue;
      }
      if (field.args.some(arg => isNeeded(arg) && !(shape.pages && arg.name === "first"))) {
        this.leave("fields that need an argument", name);
        continue;
      }
      const alias = this.alias(), { type } = shape;
      if (!type.fields && !type.possibleTypes) {
        const attribute = this.attribute(field, type, [alias]);
        kind.attributes.push(attribute);
        asked.push(`${alias}: ${field.name}`);
        if (this.names(kind, attribute)) naming.push(`${alias}: ${field.name}`);
      } else if (this.members(type).length) {
        if (withLinks) kind.links.push({ from: kind, field, alias, shape, to: this.members(type), ends: new Map(), cut: 0 });
      } else if (type.kind === "OBJECT" && !this.hasId(type) && !shape.many) {
        // Something small that belongs to the record, such as an amount with its currency.
        const parts = type.fields!.flatMap((part): [string, Attribute][] => {
          const inner = this.shape(part);
          if (!inner || inner.type.fields || inner.type.possibleTypes || part.args.some(isNeeded) || soundsPrivate(part.name)) return [];
          const partly = this.alias();
          return [[`${partly}: ${part.name}`, this.attribute({ ...part, name: `${field.name}_${part.name}` }, inner.type, [alias, partly])]];
        });
        if (parts.length) asked.push(`${alias}: ${field.name} { ${parts.map(([text]) => text).join(" ")} }`);
        kind.attributes.push(...parts.map(([, attribute]) => attribute));
      } else {
        this.leave(this.hasId(type) || type.possibleTypes ? "fields that lead to classes that are left out" : "lists of things without an id", name);
      }
    }
    kind.whole = asked.join(" ");
    kind.short = naming.join(" ");
  }

  /** Whether an attribute helps to name a record. */
  private names(kind: Kind, attribute: Attribute): boolean {
    const called = squash(attribute.name), own = squash(kind.type.name.replace(ENDING, ""));
    if (attribute.form !== "string") return false;
    if (NAMES.some(name => called === name || called === own + name)) kind.names.push(attribute);
    else if (!kind.code && CODES.test(snake(attribute.name))) kind.code = attribute;
    else if (called === "description") kind.about = attribute;
    else return false;
    return called !== "description";
  }

  private attribute({ name, description }: Field, type: Type, path: string[]): Attribute {
    const form = FORMS.find(([pattern]) => type.kind === "SCALAR" && pattern.test(type.name))?.[1] ?? "string";
    // People read what a value of an enum says about itself, if that is a name and not an explanation.
    const shown = new Map(type.enumValues?.map(value => [value.name, value.description && /^[^.\n]{1,60}$/.test(value.description) ? value.description : words(value.name)]));
    const read = (value: unknown): string[] => Array.isArray(value) ? value.flatMap(read) : value === null || value === undefined ? []
      : typeof value === "string" && !/json/i.test(type.name) ? [shown.get(value) ?? value] : [asText(value)];
    return { name, path, label: words(name), ...(description ? { description } : {}), form, read, iri: "" };
  }
}

/** JSON without what sounds private in it. Some APIs hand it out as text that holds JSON. */
function asText(value: unknown): string {
  if (typeof value === "string") {
    try { value = JSON.parse(value); } catch { return value as string; }
  }
  if (typeof value !== "object" || value === null) return String(value);
  const text = JSON.stringify(value, (name, inner: unknown) => name && soundsPrivate(name) ? undefined : inner);
  return text === "{}" || text === "[]" ? "" : text;
}

// Reading

class Reading {
  private size = PAGE;
  private records = 0;
  private readonly written = new Set<string>();
  /** Records that others link to, and that may still turn up in a list. */
  private readonly mentioned = new Map<string, { kind: Kind; node: Data }>();
  /** Interfaces and unions that a link leads to. They become broader classes. */
  private readonly groups = new Map<Type, string>();

  constructor(private readonly api: API, private readonly plan: Plan, private readonly to: Export) {}

  async everything(): Promise<Tables> {
    const { plan, to } = this;
    for (const kind of plan.kinds) {
      kind.iri = to.class(kind.type.name, { label: kind.label, ...about(kind.type) });
      for (const attribute of kind.attributes) {
        if (isPlaced(attribute, kind)) attribute.iri = OTHER_NAMES.includes(squash(attribute.name)) ? "http://www.w3.org/2004/02/skos/core#altLabel" : "";
        else attribute.iri = to.attribute(kind.iri, attribute.name, attribute, datatypeOf(attribute.form));
      }
    }
    for (const list of plan.lists) await this.list(list);
    if (plan.left.get(REFUSED)?.count === plan.lists.length) throw new Unusable("The API refused every list. It may want you to sign in: docs/graphql-import.md shows how");
    for (const { kind, node } of this.mentioned.values()) {
      this.write(kind, node);
      plan.leave("records that the API mentions and doesn't list. Only their names are there");
    }
    const links = this.links();
    const leftOut = new Map([...plan.left].map(([reason, { count, names }]) => [names.size ? `${reason} (${some([...names])})` : reason, count]));
    return { classes: plan.kinds.length + this.groups.size, records: this.records, links, leftOut };
  }

  /** Every record of one list, page after page. */
  private async list(list: List) {
    const { field, shape, kinds } = list;
    const has = (...names: string[]) => names.find(name => field.args.some(arg => arg.name === name));
    const [size, skip] = shape.pages ? ["first"] : [has("limit", "first", "take"), has("offset", "skip")];
    const cursor = field.args.find(({ name }) => name === "after");
    const seen = new Set<string>();
    let after: string | undefined, offset = 0;
    for (;;) {
      const before = this.written.size;
      let answer: { data: Data; errors: number };
      try {
        answer = await this.fitting(count => {
          const args = [size && (shape.pages || skip) && has(size) && `${size}: ${count}`, !shape.pages && size && skip && `${skip}: ${offset}`, after !== undefined && "after: $after"].filter(Boolean);
          const inside = this.each(shape, kinds, kind => `${kind.whole} ${kind.links.map(link => this.follow(link, count)).join(" ")}`);
          const variables: Variables = after === undefined ? {} : { after: { type: written(cursor!.type), value: after } };
          return [`list: ${field.name}${args.length ? `(${args.join(", ")})` : ""} { ${inside} }`, variables];
        });
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        this.plan.leave(seen.size || offset ? "lists that the API broke off, so that records are missing" : REFUSED, field.name);
        return;
      }
      const { list: value } = answer.data;
      if (answer.errors) this.plan.leave("values that the API returned an error for", undefined, answer.errors);
      const nodes = nodesOf(shape, value);
      for (const node of nodes) await this.record(list, node);
      const next = shape.pages && nextPage(value);
      if (next !== undefined && cursor && !seen.has(next)) {
        seen.add(after = next);
      } else if (!shape.pages && size && skip && nodes.length && this.written.size > before) {
        offset += nodes.length;
      } else {
        if (next !== undefined) this.plan.leave("lists that the API broke off, so that records are missing", field.name);
        return;
      }
    }
  }

  /** Asks for half as many records whenever the API refuses, until it answers. Later questions start with what worked. */
  private async fitting(question: (count: number) => [string, Variables]) {
    for (let size = this.size, last = ""; ; size = Math.ceil(size / 2)) {
      const [selection, variables] = question(size);
      // Asking the same again wouldn't help.
      if (selection === last) throw new Refused();
      last = selection;
      try {
        const answer = await this.api.ask(selection, variables);
        this.size = size;
        return answer;
      } catch (error) {
        if (!(error instanceof Refused) || error.wantsSignIn) throw error;
      }
    }
  }

  /** What to ask inside a field, for each class that it can lead to. */
  private each({ type, pages }: Shape, kinds: Kind[], ask: (kind: Kind) => string): string {
    const inside = type.possibleTypes ? `__typename ${kinds.map(kind => `... on ${kind.type.name} { ${ask(kind)} }`).join(" ")}` : ask(kinds[0]);
    return pages ? `pageInfo { hasNextPage endCursor } ${pages === "edges" ? `edges { node { ${inside} } }` : `nodes { ${inside} }`}` : inside;
  }

  private follow({ alias, field, shape, to }: Link, count: number, after = ""): string {
    const args = shape.pages && field.args.some(({ name }) => name === "first") ? `(first: ${count}${after})` : "";
    // A record that a list will bring needs no more than its name here, in case it doesn't.
    return `${alias}: ${field.name}${args} { ${this.each(shape, to, kind => kind.list ? kind.short : kind.whole)} }`;
  }

  private async record(list: List, node: unknown) {
    if (!isObject(node)) return this.plan.leave("records that the API returned an error for");
    const kind = list.shape.type.possibleTypes ? this.plan.kind(node.__typename) : list.kinds[0];
    if (!kind || !list.kinds.includes(kind)) return;
    const address = this.write(kind, node);
    if (!address) return;
    for (const link of kind.links) {
      this.connect(link, address, node[link.alias]);
      if (link.shape.pages) await this.rest(link, address, node[kind.id], nextPage(node[link.alias]));
    }
  }

  /** Further pages of the links of one record. That takes a way to ask for this record alone. */
  private async rest(link: Link, address: string, id: unknown, after: string | undefined) {
    const { type } = link.from, seen = new Set<string>();
    const one = this.plan.single(type), cursor = link.field.args.find(({ name }) => name === "after");
    while (after !== undefined && !seen.has(after)) {
      if (!one || !cursor) { link.cut++; return; }
      seen.add(after);
      const next = after;
      let value: unknown;
      try {
        const { data } = await this.fitting(count => {
          const asked = this.follow(link, count, ", after: $after");
          return [`one: ${one.name}(id: $id) { ${this.plan.shape(one)!.type === type ? asked : `... on ${type.name} { ${asked} }`} }`,
            { id: { type: written(one.args.find(({ name }) => name === "id")!.type), value: id }, after: { type: written(cursor.type), value: next } }];
        });
        value = isObject(data.one) ? data.one[link.alias] : undefined;
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        link.cut++;
        return;
      }
      this.connect(link, address, value);
      after = nextPage(value);
    }
  }

  private connect(link: Link, from: string, value: unknown) {
    for (const node of nodesOf(link.shape, value)) {
      if (!isObject(node)) continue;
      const kind = link.shape.type.possibleTypes ? this.plan.kind(node.__typename) : link.to[0];
      const id = kind && key(node[kind.id]);
      if (!kind || id === undefined) {
        this.plan.leave("links to classes that are left out", `${link.from.type.name}.${link.field.name}`);
        continue;
      }
      const address = this.to.address(kind.iri, id);
      if (!link.ends.has(from)) link.ends.set(from, new Set());
      link.ends.get(from)!.add(address);
      if (this.written.has(address)) continue;
      if (kind.list) this.mentioned.set(address, { kind, node });
      else this.write(kind, node);
    }
  }

  /** Writes a record with its attributes, once. Returns its address if this was the first time. */
  private write(kind: Kind, node: Data): string | undefined {
    const id = key(node[kind.id]);
    if (id === undefined) return void this.plan.leave("records without an id");
    const address = this.to.address(kind.iri, id);
    if (this.written.has(address)) return undefined;
    this.written.add(address);
    this.mentioned.delete(address);
    this.records++;
    const values = (attribute: Attribute) => attribute.read(attribute.path.reduce<unknown>((value, step) => isObject(value) ? value[step] : undefined, node))
      .flatMap(text => literal(text, attribute.form) ?? []);
    const first = (attribute?: Attribute) => attribute && values(attribute)[0]?.value;
    const code = first(kind.code), label = kind.names.map(first).find(Boolean) ?? code ?? `${kind.label} ${readable(id)}`;
    this.to.record(kind.iri, id, { label, code: code === label ? undefined : code, description: first(kind.about) });
    for (const attribute of kind.attributes) {
      if (attribute.iri) for (const { value, datatype } of values(attribute)) this.to.value(address, attribute.iri, value, isPlaced(attribute, kind) ? "string" : datatype as Datatype);
    }
    return address;
  }

  /** Writes the links. Many APIs show each one from both ends, and the second time adds nothing. */
  private links(): number {
    const kept: Link[] = [];
    let count = 0;
    const all = this.plan.kinds.flatMap(({ links }) => links).sort((a, b) => Number(a.shape.many) - Number(b.shape.many));
    for (const link of all) {
      if (kept.some(other => mirrors(link, other))) {
        this.plan.leave("fields that show the same links from the other end", `${link.from.type.name}.${link.field.name}`);
        continue;
      }
      kept.push(link);
      if (link.cut) this.plan.leave("records with more links than the API gives at once", `${link.from.type.name}.${link.field.name}`, link.cut);
      const property = this.to.link(link.from.iri, link.field.name, { label: words(link.field.name), ...about(link.field) }, this.range(link));
      for (const [from, ends] of link.ends) for (const to of ends) this.to.connect(from, property, to);
      count += sum(link);
    }
    return count;
  }

  /** The class that a link leads to. An interface or a union becomes a class that its members are kinds of. */
  private range({ shape: { type }, to }: Link): string {
    if (!type.possibleTypes) return to[0].iri;
    let group = this.groups.get(type);
    if (!group) {
      this.groups.set(type, group = this.to.class(type.name, { label: words(type.name), ...about(type) }));
      for (const kind of to) this.to.connect(kind.iri, "http://www.w3.org/2000/01/rdf-schema#subClassOf", group);
    }
    return group;
  }
}

const REFUSED = "lists that the API refused";

const about = ({ description }: { description: string | null }) => description?.trim() ? { description: description.trim().slice(0, 4096) } : {};
const some = (names: string[]) => names.length > 8 ? `${names.slice(0, 8).join(", ")} and ${names.length - 8} more` : names.join(", ");
/** Whether Procyon shows it in a place of its own, such as the name, and not among the attributes. */
const isPlaced = (attribute: Attribute, { names, about }: Kind) => attribute === names[0] || attribute === about || OTHER_NAMES.includes(squash(attribute.name));
const key = (id: unknown) => typeof id === "string" && id || typeof id === "number" ? String(id) : undefined;

function nodesOf({ many, pages }: Shape, value: unknown): unknown[] {
  if (pages) {
    const found = isObject(value) ? value[pages] : undefined;
    const list = Array.isArray(found) ? found as unknown[] : [];
    return pages === "nodes" ? list : list.map(edge => isObject(edge) ? edge.node : undefined);
  }
  return many ? Array.isArray(value) ? value.flat(4) : [] : value === null || value === undefined ? [] : [value];
}

/** The mark to go on from, if there is more. */
function nextPage(value: unknown): string | undefined {
  const page = isObject(value) ? value.pageInfo : undefined;
  return isObject(page) && page.hasNextPage === true && typeof page.endCursor === "string" ? page.endCursor : undefined;
}

const sum = ({ ends }: Link) => [...ends.values()].reduce((total, { size }) => total + size, 0);

/** Whether a link says nothing that the other one doesn't say in the opposite direction. */
function mirrors(link: Link, other: Link): boolean {
  if (link === other || !other.to.includes(link.from) || !link.to.includes(other.from)) return false;
  // A few links can be the same by chance, unless the field is called after where they come from, such as `antibodies`.
  if (sum(link) < 5 && !isPlural(link.field.name.replace(/_?set$/i, ""), other.from.type.name)) return false;
  if (sum(link) !== sum(other) && !link.cut) return false;
  return [...link.ends].every(([from, ends]) => [...ends].every(to => other.ends.get(to)?.has(from)));
}

/** Relay hides a type and a number in base64. In a name, the number alone says more. */
function readable(id: string): string {
  const text = Buffer.from(id, "base64").toString("latin1");
  const found = /^\w+:([\x21-\x7e]+)$/.exec(text);
  return found && Buffer.from(text, "latin1").toString("base64") === id ? found[1] : id;
}
