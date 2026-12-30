/**
 * The GraphQL schema for one scope: a type for each class that has records, with a field for each
 * attribute and link. It is made from what this reader can see, and holds no trace of anything else.
 */
import {
  GraphQLBoolean, GraphQLEnumType, GraphQLError, GraphQLID, GraphQLInputObjectType, GraphQLInt, GraphQLInterfaceType, GraphQLList, GraphQLNonNull,
  GraphQLObjectType, GraphQLScalarType, GraphQLSchema, GraphQLString,
  type GraphQLFieldConfig, type GraphQLFieldConfigArgumentMap, type GraphQLFieldConfigMap, type GraphQLInputFieldConfig, type GraphQLNullableType,
} from "graphql";
import { LIMITS, type Condition, type Fact, type Kind, type Note, type Proof, type Reply } from "../contract/explorer.ts";
import { DOMAIN, RANGE } from "../contract/release.ts";
import { position, type Engine } from "./index.ts";
import { Names, type Way } from "./names.ts";
import { meets } from "./pattern.ts";
import { canonical, valid, type Cursors } from "./request.ts";
import { Budget, Stopped, type Run } from "./run.ts";
import { ENTITY, type Scope } from "./scope.ts";
import { fold } from "./text.ts";

const STEPS = 20_000_000;
/** Most text in one answer, in characters. */
export const MOST_TEXT = 16 * 1024 * 1024;

/** What one question may use. Everything it looks at and everything it says is counted here. */
export class Use {
  readonly budget: Budget;
  private left = MOST_TEXT;

  constructor(run: Run) {
    this.budget = new Budget(STEPS, run);
  }

  say<T extends string | number | boolean>(value: T | undefined): T | null {
    this.left -= typeof value === "string" ? value.length : 8;
    if (this.left < 0) throw new Stopped("bytes");
    return value ?? null;
  }
}

/** Records are positions in the scope until someone asks for a name. So are facts, which belong to the record in the same place. */
interface List { total: number; items: number[]; facts: number[][]; next: string | null }
interface Link { item: number; facts: number[] }
type Where = Record<string, Record<string, unknown> | null>;
interface ListArgs { first: number; after?: string | null; search?: string | null; kind?: Kind | null; where?: Where | null }

/** Stands for any class, or for none. */
const ANY = -1;
/** What a field of a class means. `far` is the class at the other end of a link. */
interface Property { relationship: number; way: Way; far: number }
interface Shape {
  item: number;
  name: string;
  total: number;
  properties: Map<string, Property>;
  type: GraphQLObjectType | GraphQLInterfaceType;
  /** A list of links to it, and conditions on its records and on links to them. */
  links: GraphQLObjectType;
  where?: GraphQLInputObjectType;
  linkWhere: GraphQLInputObjectType;
}

// Values

const NUMBER = /^(integer|decimal|double|float|long|int|short|byte|unsigned(Long|Int|Short|Byte)|(positive|negative|nonPositive|nonNegative)Integer)$/;
/** A number or a truth value as JSON has it, and everything else as text, also a number that JSON can't hold exactly. */
function plain(value: string, datatype: string): string | number | boolean {
  if (datatype === "boolean") return value === "true" || value === "1";
  const number = NUMBER.test(datatype) && value.replace(/\D/g, "").length <= 15 ? Number(value) : NaN;
  return Number.isFinite(number) ? number : value;
}
function written(value: unknown): string {
  if (["string", "number", "boolean"].includes(typeof value)) return String(value);
  throw new GraphQLError("This has to be text, a number, true or false.");
}

const VALUE = new GraphQLScalarType<string, unknown>({
  name: "Value", description: "Text, a number, true or false, as the source recorded it. A date is text such as 2026-12-30.",
  coerceOutputValue: value => value, coerceInputValue: written,
  coerceInputLiteral: node => written("value" in node && node.kind !== "EnumValue" ? node.value : undefined),
});
const KIND = new GraphQLEnumType({ name: "Kind", description: "Whether a source recorded something, or a rule worked it out.", values: { Original: {}, Calculated: {} } });
const VALUE_WHERE = new GraphQLInputObjectType({
  name: "ValueWhere", description: "A condition on an attribute. Capital letters and accents don't matter.",
  fields: {
    is: { type: VALUE }, contains: { type: VALUE },
    from: { type: VALUE, description: "At least this number, or this day or later." }, to: { type: VALUE, description: "At most this number, or this day or earlier." },
    present: { type: GraphQLBoolean, description: "Whether there is a value at all." },
  },
});

const required = <T extends GraphQLNullableType>(type: T) => new GraphQLNonNull(type);
const listOf = <T extends GraphQLNullableType>(type: T) => required(new GraphQLList(required(type)));

// The cost of a question is worked out from extensions: `rows` is the most that a list can have, and `times` how often a field holds what is inside it.
const times = (count: number | "page") => ({ extensions: { times: count } });

const PAGE: GraphQLFieldConfigArgumentMap = {
  first: { type: required(GraphQLInt), default: { value: LIMITS.page }, description: `How many to return, up to ${LIMITS.maxPage}.` },
  after: { type: GraphQLString, description: "`next` of the page before." },
};
const SEARCH: GraphQLFieldConfigArgumentMap = { search: { type: GraphQLString, description: "Text in a record's name, short code or other names. The best matches come first." } };
const ONLY: GraphQLFieldConfigArgumentMap = { kind: { type: KIND, description: "Only recorded links, or only calculated ones." } };

export function makeSchema(engine: Engine, cursors: Cursors): GraphQLSchema {
  const { scope } = engine, { at } = scope;
  const names = new Names(scope), { groups, used } = survey(scope);
  const within = new Map(names.classes.map(item => [item, scope.within(at.ids[item])]));
  /** Whether everything in one class also belongs to the other. */
  const belongs = (item: number, broad: number) => item >= 0 && broad >= 0 && within.get(broad)![item] === 1;
  /** Whether records with these classes belong to one class. */
  const isIn = (classes: number[], item: number) => item === ANY || classes.some(one => belongs(one, item));
  const total = (item: number) => groups.reduce((sum, { classes, count }) => sum + (isIn(classes, item) ? count : 0), 0);
  const shown = names.classes.filter(item => total(item) > 0);
  /** Classes with narrower ones. They are interfaces, so that `... on` a narrower one works inside a list of them. */
  const broad = new Set([ANY, ...shown.filter(item => shown.some(other => belongs(other, item) && !belongs(item, other)))]);
  const about = (item: number) => [at.labels[item], at.descriptions.get(item)].filter(Boolean).join(". ");

  // What every record has

  const origin = (id: string) => scope.graphs.find(graph => graph.id === id)!;
  const note = new GraphQLObjectType<Note, Use>({
    name: "Note", description: "Context to read before relying on a record. Never an error in the data.",
    fields: {
      reason: { type: required(GraphQLString), description: "In one word: missing, repeated, uncertain, limit, contradiction or other." },
      text: { type: required(GraphQLString), resolve: ({ text }, _, use) => use.say(text) },
      source: { type: required(GraphQLString), resolve: ({ graph }, _, use) => use.say(origin(graph).origin) },
    },
  });
  const record: GraphQLFieldConfigMap<number, Use> = {
    id: { type: required(GraphQLID), resolve: (item, _, use) => use.say(at.ids[item]) },
    label: { type: required(GraphQLString), resolve: (item, _, use) => use.say(at.labels[item]) },
    code: { type: GraphQLString, description: "Published short reference, such as a catalogue number.", resolve: (item, _, use) => use.say(at.codes.get(item)) },
    description: { type: GraphQLString, resolve: (item, _, use) => use.say(at.descriptions.get(item)) },
    type: { type: GraphQLID, description: "Identifier of its class. Empty when there is none, neither recorded nor calculated.", resolve: (item, _, use) => use.say(at.ids[at.type[item]]) },
    className: { type: GraphQLString, description: "Name of its class.", resolve: (item, _, use) => use.say(at.labels[at.type[item]]) },
    notes: { type: listOf(note), resolve: item => scope.notes(item) },
  };

  // Facts, and why they hold

  /** How many facts any one explanation rests on at most. */
  const premises = at.rules.reduce((most, _, i) => Math.max(most, at.firstPremise[i + 1] - at.firstPremise[i]), 0);
  const fact: GraphQLObjectType<Fact, Use> = new GraphQLObjectType<Fact, Use>({
    name: "Fact", description: "One statement in one source.",
    fields: () => ({
      id: { type: required(GraphQLID), resolve: ({ id }, _, use) => use.say(id) },
      text: {
        type: required(GraphQLString), description: "The statement in words.",
        resolve: ({ subject, predicate, object }, _, use) => use.say([subject.label, predicate.label, "id" in object ? object.label : object.value].join(" → ")),
      },
      subject: { type: required(GraphQLID), resolve: ({ subject }, _, use) => use.say(subject.id) },
      predicate: { type: required(GraphQLID), resolve: ({ predicate }, _, use) => use.say(predicate.id) },
      object: { type: GraphQLID, description: "Empty when the statement ends in a value.", resolve: ({ object }, _, use) => use.say("id" in object ? object.id : undefined) },
      kind: { type: required(KIND) },
      source: { type: required(GraphQLString), resolve: ({ graph }, _, use) => use.say(origin(graph).origin) },
      version: { type: required(GraphQLString), resolve: ({ graph }, _, use) => use.say(origin(graph).version) },
      why: {
        type: reason, description: "What it was calculated from. Empty when it was recorded.",
        resolve: ({ id, kind }, _, use) => {
          use.budget.spend(100);
          return kind === "Calculated" ? (engine.answer({ v: 1, op: "explain", input: { id } }) as Reply<"explain">).data?.proof : null;
        },
      },
    }),
  });
  const reason = new GraphQLObjectType<Proof, Use>({
    name: "Reason", description: "Why a calculated fact holds.",
    fields: {
      rule: { type: required(GraphQLString), resolve: ({ rule }, _, use) => use.say(rule.label) },
      meaning: { type: GraphQLString, description: "The rule in a sentence.", resolve: ({ rule }, _, use) => use.say(rule.description) },
      premises: { type: listOf(fact), description: "What it rests on, in reading order. A calculated one has a `why` of its own.", ...times(premises) },
      fingerprint: { type: required(GraphQLID), description: "The same facts, rule and versions always give the same one." },
    },
  });

  // Lists

  /** The page that was asked for, out of everything that fits. */
  function page(question: unknown[], { first, after }: ListArgs, items: number[], facts: number[][] = []): List {
    const key = canonical(["graphql", ...question]);
    const from = cursors.offset(key, { cursor: after ?? undefined }), to = Math.min(from + first, items.length);
    return { total: items.length, items: items.slice(from, to), facts: facts.slice(from, to), next: to < items.length ? cursors.issue(key, to) : null };
  }
  const listType = (shape: Shape, name: string, link?: GraphQLObjectType) => new GraphQLObjectType<List, Use>({
    name, fields: () => ({
      total: { type: required(GraphQLInt), description: "How many there are in all." },
      records: { type: listOf(shape.type), resolve: ({ items }) => items, ...times("page") },
      ...link ? { links: {
        type: listOf(link), description: "The same records, each with the facts that link it.", ...times("page"),
        resolve: ({ items, facts }) => items.map((item, i): Link => ({ item, facts: facts[i] })),
      } } : {},
      next: { type: GraphQLString, description: "Give this to `after` for the next page. Empty on the last one." },
    }),
  });

  // A shape for each class, and one for any record

  function makeShape(item: number): Shape {
    const name = item === ANY ? "Record" : names.type(item);
    const properties = item === ANY ? new Map<string, Property>() : propertiesOf(item);
    const shape = { item, name, total: total(item), properties } as Shape;
    shape.type = broad.has(item) ? new GraphQLInterfaceType({
      name, description: item === ANY ? "What every record has, whatever its class." : about(item),
      // Two classes can belong to each other. Then neither stands above the other.
      interfaces: () => above(item).filter(other => other !== item && !belongs(other, item)).map(interfaceOf),
      fields: () => ({ ...record, ...fieldsOf(properties) }),
      // A record can have several classes. Here it counts as the first that belongs to this one.
      resolveType: (one: number) => own(item === ANY ? at.type[one] : scope.classesOf(one).find(type => belongs(type, item))!),
    }) : makeObject(item, name, about(item), properties);
    const link = new GraphQLObjectType<Link, Use>({
      name: name + "Link", fields: () => ({
        record: { type: required(shape.type), resolve: link => link.item },
        facts: { type: listOf(fact), description: "Several when more than one source says so.", resolve: ({ facts }) => facts.map(one => scope.fact(one)), ...times(2) },
      }),
    });
    shape.links = listType(shape, name + "Links", link);
    if (properties.size) {
      shape.where = new GraphQLInputObjectType({
        name: name + "Where", description: "Conditions that must all hold.",
        fields: () => Object.fromEntries([...properties].map(([field, { way, far }]): [string, GraphQLInputFieldConfig] => [field, { type: way === "value" ? VALUE_WHERE : shapes.get(far)!.linkWhere }])),
      });
    }
    shape.linkWhere = new GraphQLInputObjectType({
      name: name + "LinkWhere", description: "A condition on links. Without anything else, there has to be at least one.",
      fields: {
        record: { type: GraphQLID, description: "To this very record." }, atLeast: { type: GraphQLInt, description: "To at least this many different records." },
        none: { type: GraphQLBoolean, description: "No such link at all." }, ...whereOf(shape),
      },
    });
    return shape;
  }
  const makeObject = (item: number, name: string, description: string, properties: Map<string, Property>) => new GraphQLObjectType<number, Use>({
    name, description, interfaces: () => above(item).map(interfaceOf), fields: () => ({ ...record, ...fieldsOf(properties) }),
  });
  const above = (item: number) => [...broad].filter(other => other === ANY || belongs(item, other));
  const interfaceOf = (item: number) => shapes.get(item)!.type as GraphQLInterfaceType;
  /** The type of a record with this class. In a class with narrower ones, it is one that belongs to none of them. */
  const own = (item: number) => (broad.has(item) ? "Other" : "") + (item === ANY ? "Record" : names.type(item));
  const whereOf = ({ where }: Shape): Record<string, { type: GraphQLInputObjectType; description: string }> =>
    where ? { where: { type: where, description: "Conditions that must all hold." } } : {};

  const shapes = new Map<number, Shape>();
  for (const item of [ANY, ...shown]) shapes.set(item, makeShape(item));
  const others = [...new Set(groups.flatMap(({ classes }) => classes.length ? classes : [ANY]))].filter(item => broad.has(item)).map(item => item === ANY
    ? makeObject(ANY, own(ANY), "A record without a class.", propertiesOf(ANY))
    : makeObject(item, own(item), `${about(item)} This one belongs to no narrower class.`, shapes.get(item)!.properties));

  // Attributes and links

  /** What the definitions give a class, and what its records say beyond that. */
  function propertiesOf(item: number): Map<string, Property> {
    const found = new Map<string, Property>();
    for (const relationship of names.relationships) {
      const [values, links] = [used.has(key(relationship, "value")), used.has(key(relationship, "out"))];
      const literal = names.leadsToValue(relationship) || values && !links;
      for (const way of ["value", "out", "in"] as const) {
        const usual = literal === (way === "value");
        if (!usual && !(way === "value" ? values : links)) continue;
        const add = (fits: boolean) => found.set(names.field(relationship, way, fits, !usual), { relationship, way, far: way === "value" ? ANY : farEnd(relationship, way) });
        if (names.fits(relationship, way, item)) add(true);
        // What a broader class has, a narrower one needs too.
        const beyond = [...used.get(key(relationship, way))?.groups ?? []].flatMap(({ classes }) => classes.length ? classes : [ANY]).filter(type => !names.fits(relationship, way, type));
        if (beyond.some(type => type === item || belongs(item, type))) add(false);
      }
    }
    return found;
  }
  /** The class at the other end, if the definitions name exactly one and every link agrees. */
  function farEnd(relationship: number, way: "in" | "out"): number {
    const [only, ...more] = names.declared(relationship, way === "out" ? RANGE : DOMAIN);
    const met = used.get(key(relationship, way === "out" ? "in" : "out"))?.groups ?? new Set();
    return shown.includes(only) && !more.length && [...met].every(({ classes }) => isIn(classes, only)) ? only : ANY;
  }

  const fieldsOf = (properties: Map<string, Property>): GraphQLFieldConfigMap<number, Use> =>
    Object.fromEntries([...properties].map(([name, property]) => [name, property.way === "value" ? attribute(property) : links(property)]));
  const attribute = ({ relationship }: Property): GraphQLFieldConfig<number, Use> => ({
    type: listOf(VALUE), description: about(relationship),
    resolve(item, _, use) {
      const values = new Set<string | number | boolean>();
      for (let i = at.firstValue[item]; i < at.firstValue[item + 1]; i++) {
        use.budget.spend();
        if (at.valuePredicate[i] === relationship) values.add(plain(at.values[i], at.datatypes[i]));
      }
      return Array.from(values, value => use.say(value));
    },
  });
  const links = ({ relationship, way, far }: Property): GraphQLFieldConfig<number, Use> => ({
    type: required(shapes.get(far)!.links), description: (way === "in" ? "Links that lead here. " : "") + about(relationship),
    args: { ...PAGE, ...ONLY, ...whereOf(shapes.get(far)!) }, extensions: { rows: used.get(key(relationship, way))?.most ?? 0, relationship, way },
    resolve(item, args, use) {
      const { kind, where } = args as ListArgs, passes = filter(where, far, use);
      const items: number[] = [], facts: number[][] = [];
      const [start, end] = scope.along(item, way as "in" | "out", relationship);
      let last = -1;
      // Facts about one neighbour follow each other, and become one row.
      for (let i = start; i < end; i++) {
        use.budget.spend();
        const position = at.edges[i] >>> 1, neighbour = scope.neighbour(at.edges[i]);
        if (kind && scope.kind(at.source[position]) !== kind) continue;
        if (neighbour === last) facts.at(-1)!.push(position);
        else if (passes(neighbour)) {
          items.push(last = neighbour);
          facts.push([position]);
        }
      }
      return page([at.ids[item], at.ids[relationship], way, kind, where], args as ListArgs, items, facts);
    },
  });

  // Conditions, which become the same ones that the Ask page uses

  function conditions(where: Where, item: number): Condition[] {
    return Object.entries(where).flatMap(([name, test]): Condition[] => {
      const { relationship, way, far } = shapes.get(item)!.properties.get(name)!, predicate = at.ids[relationship];
      if (!test) return [];
      if (way === "value") {
        return Object.entries(test).filter(([, value]) => value !== null).map(([how, value]) =>
          how === "present" ? { predicate, test: value ? "present" : "absent" } : { predicate, test: how as "is", value: value as string });
      }
      const { record, atLeast, none, where: inner } = test as { record?: string | null; atLeast?: number | null; none?: boolean | null; where?: Where | null };
      return [{
        predicate, direction: way, ...record ? { item: record } : {}, ...none ? { count: "none" } : typeof atLeast === "number" ? { count: atLeast } : {},
        ...inner ? { where: conditions(inner, far) } : {},
      }];
    });
  }
  function filter(where: Where | null | undefined, item: number, use: Use): (item: number) => boolean {
    const all = where ? conditions(where, item) : [];
    if (!all.length) return () => true;
    if (!valid({ v: 1, op: "pattern", input: { type: "any", where: all } })) throw new Stopped("invalid");
    return meets(scope, all, use.budget);
  }

  // Where questions start

  /** The records of a class in label order, or those that fit a search with the best ones first. */
  const everything = (shape: Shape): GraphQLFieldConfig<unknown, Use> => ({
    type: required(listType(shape, shape.name + "List")), description: shape.item === ANY ? "Every record." : about(shape.item),
    args: { ...PAGE, ...SEARCH, ...whereOf(shape) }, extensions: { rows: shape.total },
    resolve(_, args, use) {
      const { search, where } = args as ListArgs, passes = filter(where, shape.item, use), wanted = fold(search?.trim() ?? "");
      const places: number[][] = [[], [], [], []];
      for (const item of at.byRank) {
        use.budget.spend(wanted ? 4 : 1);
        if (at.category[item] !== ENTITY || shape.item !== ANY && !scope.isIn(within.get(shape.item)!, item)) continue;
        const place = wanted ? position(at.text[item], wanted) : 0;
        if (place >= 0 && passes(item)) places[place].push(item);
      }
      return page([shape.name, search, where], args as ListArgs, places.flat());
    },
  });
  return new GraphQLSchema({
    types: others,
    query: new GraphQLObjectType<unknown, Use>({
      name: "Query", description: "Everything you have access to, and nothing else.",
      fields: {
        record: {
          type: shapes.get(ANY)!.type, description: "One record by its identifier. Empty when there is none.", args: { id: { type: required(GraphQLID) } },
          resolve(_, { id }) {
            const item = scope.find(id as string);
            return item !== undefined && at.category[item] === ENTITY ? item : null;
          },
        },
        records: everything(shapes.get(ANY)!),
        ...Object.fromEntries(shown.map(item => [names.list(item), everything(shapes.get(item)!)])),
      },
    }),
  });
}

const key = (relationship: number, way: Way) => `${relationship} ${way}`;

/** Records that have the same narrowest classes. Nearly always that is one class, or none. */
interface Group { classes: number[]; count: number }
/** What the records really do: how many there are of each class, and which classes stand at the ends of each relationship. */
function survey(scope: Scope) {
  const { at } = scope;
  const groups = new Map<string, Group>();
  /** `most` is the number of different neighbours that the busiest record has. */
  const used = new Map<string, { groups: Set<Group>; most: number }>();
  const ways = { out: [] as string[], in: [] as string[], value: [] as string[] };
  const see = (relationship: number, way: Way, group: Group, count: number) => {
    const name = ways[way][relationship] ??= key(relationship, way);
    let found = used.get(name);
    if (!found) used.set(name, found = { groups: new Set(), most: 0 });
    found.groups.add(group);
    if (count > found.most) found.most = count;
  };
  for (let item = 0; item < at.ids.length; item++) {
    if (at.category[item] !== ENTITY) continue;
    const classes = scope.classesOf(item), name = classes.join();
    let group = groups.get(name);
    if (!group) groups.set(name, group = { classes, count: 0 });
    group.count++;
    const end = at.firstEdge[item + 1];
    // Links of one kind follow each other, and among them those to one neighbour.
    for (let i = at.firstEdge[item]; i < end;) {
      const way = at.edges[i] & 1, relationship = at.predicate[at.edges[i] >>> 1];
      let count = 0;
      for (let last = -1; i < end && (at.edges[i] & 1) === way && at.predicate[at.edges[i] >>> 1] === relationship; i++) {
        if (scope.neighbour(at.edges[i]) !== last) count++;
        last = scope.neighbour(at.edges[i]);
      }
      see(relationship, way ? "in" : "out", group, count);
    }
    for (let i = at.firstValue[item]; i < at.firstValue[item + 1]; i++) see(at.valuePredicate[i], "value", group, 1);
  }
  return { groups: [...groups.values()], used };
}
