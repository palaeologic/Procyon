/** Reads what a plan names, page after page, and writes it with `Export`. */
import { Unusable } from "../../server/releases.ts";
import type { Tables } from "../csv.ts";
import type { Export } from "../export.ts";
import { words } from "../sql/guess.ts";
import { datatypeOf } from "../sql/structure.ts";
import { literal } from "../sql/values.ts";
import { isObject, Refused, type Answer, type API, type Data, type Variables } from "./api.ts";
import { about, isCalledAfter, isOtherName, type Attribute, type Kind, type Link, type List, type Plan } from "./plan.ts";
import { argument, written, type Shape, type Type } from "./types.ts";

/** Records to ask for at once, at first. If the API finds that too many, half as many, and so on. */
const PAGE = 100;
/** Fewer links than this can be the same as others by chance. */
const FEW = 5;
const REFUSED = "lists that the API refused";
const BROKEN_OFF = "lists that the API broke off, so that records are missing";
const ALSO_CALLED = "http://www.w3.org/2004/02/skos/core#altLabel", SUBCLASS = "http://www.w3.org/2000/01/rdf-schema#subClassOf";

export class Reading {
  private size = PAGE;
  /** Lists inside records, by the name they have in every query. Each may have a limit of its own. */
  private readonly limited: Set<unknown>;
  private readonly written = new Set<string>();
  /** Records that others link to, and that may still turn up in a list. */
  private readonly mentioned = new Map<string, { kind: Kind; node: Data }>();
  /** Interfaces and unions that a link leads to. They become broader classes. */
  private readonly groups = new Map<Type, string>();

  constructor(private readonly api: API, private readonly plan: Plan, private readonly to: Export) {
    this.limited = new Set(plan.kinds.flatMap(({ links }) => links).filter(({ shape }) => shape.pages).map(({ alias }) => alias));
  }

  async everything(): Promise<Tables> {
    const { plan, to } = this;
    for (const kind of plan.kinds) {
      kind.iri = to.class(kind.type.name, { label: kind.label, ...about(kind.type) });
      for (const attribute of kind.attributes) {
        // The name and the text of a record have places of their own.
        if (attribute === kind.names[0] || attribute === kind.about) continue;
        attribute.iri = isOtherName(attribute) ? ALSO_CALLED : to.attribute(kind.iri, attribute.name, attribute, datatypeOf(attribute.form));
      }
    }
    let refused = 0;
    for (const list of plan.lists) {
      const problem = await this.list(list);
      if (problem) plan.leave(problem, list.field.name);
      if (problem === REFUSED) refused++;
    }
    if (refused === plan.lists.length) throw new Unusable("The API refused every list. It may want you to sign in: docs/graphql-import.md shows how");
    for (const { kind, node } of this.mentioned.values()) {
      this.write(kind, node);
      plan.leave("records that the API mentions and doesn't list. Only their names are there");
    }
    const links = this.links();
    return { classes: plan.kinds.length + this.groups.size, records: this.written.size, links, leftOut: plan.leftOut };
  }

  /** Every record of one list. Says what went wrong if that isn't possible. */
  private async list(list: List): Promise<string | undefined> {
    const { field, shape, kinds } = list;
    const after = argument(field, "after"), first = argument(field, "first");
    const [limit, skip] = shape.pages ? [] : [argument(field, "limit", "first", "take"), argument(field, "offset", "skip")];
    const seen = new Set<string>();
    let cursor: string | undefined, offset = 0;
    for (;;) {
      const question = (count: number): [string, Variables] => {
        const args = [shape.pages && first && `first: ${count}`, cursor !== undefined && "after: $after", limit && skip && `${limit.name}: ${count}, ${skip.name}: ${offset}`].filter(Boolean).join(", ");
        const inside = this.inside(shape, kinds, kind => [kind.whole, ...kind.links.map(link => this.follow(link, count))].join(" "));
        return [`list: ${field.name}${args && `(${args})`} { ${inside} }`, cursor === undefined ? {} : { after: { type: written(after!.type), value: cursor } }];
      };
      let answer: Answer;
      try {
        answer = await this.fitting(question);
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        return cursor !== undefined || offset ? BROKEN_OFF : REFUSED;
      }
      const { list: value } = answer.data, before = this.written.size, nodes = nodesOf(shape, value);
      if (answer.errors.length) this.plan.leave("values that the API returned an error for", "", answer.errors.length);
      for (const node of nodes) await this.record(list, node);
      if (shape.pages) {
        const next = nextPage(value);
        if (!next) return undefined;
        if (!after || !next.cursor || seen.has(next.cursor)) return BROKEN_OFF;
        seen.add(cursor = next.cursor);
      } else {
        // An API that doesn't know the offset would send the same records for ever.
        if (!limit || !skip || this.written.size === before) return undefined;
        offset += nodes.length;
      }
    }
  }

  /** Asks for fewer records whenever the API refuses, until it answers. Later questions start with what worked. */
  private async fitting(question: (count: number) => [string, Variables]): Promise<Answer> {
    let partial: Answer | undefined;
    for (let size = this.size, last = ""; ;) {
      const [selection, variables] = question(size);
      if (selection === last) {
        // Asking the same again wouldn't help.
        if (!partial) throw new Refused();
        // Fewer didn't help either, so the size wasn't what was wrong with these lists.
        for (const step of partial.errors.flat()) this.limited.delete(step);
        return partial;
      }
      last = selection;
      try {
        const answer = await this.api.ask(selection, variables);
        if (answer.errors.flat().some(step => this.limited.has(step))) {
          partial ??= answer;
          size = Math.ceil(size / 2);
          continue;
        }
        this.size = size;
        return answer;
      } catch (error) {
        if (!(error instanceof Refused) || error.why === "sign-in") throw error;
        // Waiting for an answer that never comes takes long, so there are only a few tries.
        size = Math.ceil(size / (error.why === "too much" ? 10 : 2));
      }
    }
  }

  /** What to ask inside a field, for each class that it can lead to. */
  private inside({ type, pages }: Shape, kinds: Kind[], ask: (kind: Kind) => string): string {
    const each = type.possibleTypes ? `__typename ${kinds.map(kind => `... on ${kind.type.name} { ${ask(kind)} }`).join(" ")}` : ask(kinds[0]);
    if (!pages) return each;
    return `pageInfo { hasNextPage endCursor } ${pages === "edges" ? `edges { node { ${each} } }` : `nodes { ${each} }`}`;
  }

  private follow({ alias, field, shape, to }: Link, count: number, after = ""): string {
    const args = shape.pages && argument(field, "first") ? `(first: ${count}${after})` : "";
    // A record that a list will bring needs no more than its name here, in case it doesn't.
    return `${alias}: ${field.name}${args} { ${this.inside(shape, to, kind => kind.list ? kind.short : kind.whole)} }`;
  }

  private async record(list: List, node: unknown) {
    if (!isObject(node)) return this.plan.leave("records that the API left empty");
    const kind = list.shape.type.possibleTypes ? this.plan.kind(node.__typename) : list.kinds[0];
    if (!kind) return this.plan.leave("records of classes that are left out", list.field.name);
    const address = list.kinds.includes(kind) ? this.write(kind, node) : undefined;
    if (!address) return;
    for (const link of kind.links) {
      this.connect(link, address, node[link.alias]);
      if (nextPage(node[link.alias]) && !await this.rest(link, address, node)) link.cut++;
    }
  }

  /** Further pages of the links of one record. False if there are more than the API gives. */
  private async rest(link: Link, address: string, node: Data): Promise<boolean> {
    const { from: kind, field, alias } = link, one = this.plan.single(kind), after = argument(field, "after"), seen = new Set<string>();
    for (let next = nextPage(node[alias]); next; ) {
      const { cursor } = next;
      if (!one || !after || !cursor || seen.has(cursor)) return false;
      seen.add(cursor);
      let data: Data;
      try {
        ({ data } = await this.fitting(count => {
          const asked = this.follow(link, count, ", after: $after");
          return [`one: ${one.field.name}(${kind.key.name}: $key) { ${one.isMixed ? `... on ${kind.type.name} { ${asked} }` : asked} }`,
            { key: { type: written(argument(one.field, kind.key.name)!.type), value: node[kind.id] }, after: { type: written(after.type), value: cursor } }];
        }));
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        return false;
      }
      const value = isObject(data.one) ? data.one[alias] : undefined;
      if (!isObject(value)) return false;
      this.connect(link, address, value);
      next = nextPage(value);
    }
    return true;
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

  /** Writes a record with its attributes. Returns its address if this is the first time. */
  private write(kind: Kind, node: Data): string | undefined {
    const id = key(node[kind.id]);
    if (id === undefined) return void this.plan.leave("records without an id");
    const address = this.to.address(kind.iri, id);
    if (this.written.has(address)) return undefined;
    this.written.add(address);
    this.mentioned.delete(address);
    const values = ({ path, read, form }: Attribute) => read(path.reduce<unknown>((value, step) => isObject(value) ? value[step] : undefined, node)).flatMap(text => literal(text, form) ?? []);
    const first = (attribute?: Attribute) => attribute && values(attribute)[0]?.value;
    const code = first(kind.code), label = kind.names.map(first).find(Boolean) ?? code ?? `${kind.label} ${readable(id)}`;
    this.to.record(kind.iri, id, { label, code: code === label ? undefined : code, description: first(kind.about) });
    for (const attribute of kind.attributes.filter(({ iri }) => iri)) {
      for (const { value, datatype } of values(attribute)) this.to.value(address, attribute.iri, value, datatype);
    }
    return address;
  }

  /** Writes the links. Many APIs show each one from both ends, and the second time adds nothing. */
  private links(): number {
    const kept: Link[] = [];
    // A single target says more clearly what a link means than a list of whatever has that target.
    for (const link of this.plan.kinds.flatMap(({ links }) => links).sort((a, b) => Number(a.shape.many) - Number(b.shape.many))) {
      const name = `${link.from.type.name}.${link.field.name}`;
      if (kept.some(other => mirrors(link, other))) {
        this.plan.leave("fields that show the same links from the other end", name);
        continue;
      }
      kept.push(link);
      if (link.cut) this.plan.leave("records with more links than the API gives at once", name, link.cut);
      const property = this.to.link(link.from.iri, link.field.name, { label: words(link.field.name), ...about(link.field) }, this.range(link));
      for (const [from, ends] of link.ends) for (const end of ends) this.to.connect(from, property, end);
    }
    return kept.reduce((total, link) => total + size(link), 0);
  }

  /** The class that a link leads to. An interface or a union becomes a class that its members are kinds of. */
  private range({ shape: { type }, to }: Link): string {
    if (!type.possibleTypes) return to[0].iri;
    let group = this.groups.get(type);
    if (!group) {
      this.groups.set(type, group = this.to.class(type.name, { label: words(type.name), ...about(type) }));
      for (const kind of to) this.to.connect(kind.iri, SUBCLASS, group);
    }
    return group;
  }
}

const key = (id: unknown) => typeof id === "string" && id || typeof id === "number" ? String(id) : undefined;
const size = ({ ends }: Link) => [...ends.values()].reduce((total, { size }) => total + size, 0);

function nodesOf({ many, pages }: Shape, value: unknown): unknown[] {
  if (pages) {
    const found = isObject(value) ? value[pages] : undefined;
    return Array.isArray(found) ? found.map((one: unknown) => pages === "nodes" ? one : isObject(one) ? one.node : undefined) : [];
  }
  if (many) return Array.isArray(value) ? value.flat(4) : [];
  return value === null || value === undefined ? [] : [value];
}

/** Undefined if there is no more. Without a cursor there is more, but no way to get it. */
function nextPage(value: unknown): { cursor?: string } | undefined {
  const page = isObject(value) ? value.pageInfo : undefined;
  if (!isObject(page) || page.hasNextPage !== true) return undefined;
  return typeof page.endCursor === "string" && page.endCursor ? { cursor: page.endCursor } : {};
}

/** Whether a link says nothing that the other one doesn't say in the opposite direction. */
function mirrors(link: Link, other: Link): boolean {
  if (link === other || !other.to.includes(link.from) || !link.to.includes(other.from)) return false;
  if (size(link) < FEW && !isCalledAfter(link.field.name.replace(/_?set$/i, ""), other.from.type.name)) return false;
  // If some couldn't be read, those that are there have to be among the others.
  if (size(link) !== size(other) && !link.cut) return false;
  return [...link.ends].every(([from, ends]) => [...ends].every(end => other.ends.get(end)?.has(from)));
}

/** Relay hides a type and a number in base64. In a name, the number alone says more. */
function readable(id: string): string {
  const text = Buffer.from(id, "base64").toString("latin1");
  const found = /^\w+:([\x21-\x7e]+)$/.exec(text);
  return found && Buffer.from(text, "latin1").toString("base64") === id ? found[1] : id;
}
