/** Decides what to read: which types are classes, which list gives their records, and what their fields become. */
import { Unusable } from "../../server/releases.ts";
import { snake, soundsPrivate } from "../private.ts";
import { words } from "../sql/guess.ts";
import type { Type as Form } from "../sql/structure.ts";
import { asksForMore, argument, isPlain, keyOf, type Field, type Shape, type Type, type Types } from "./types.ts";

/** One attribute: where it is in an answer, and how to write what is there. */
export interface Attribute { name: string; label: string; description?: string; path: string[]; form: Form; read: (value: unknown) => string[]; iri: string }
/** `ends` holds the addresses at both ends. `cut` counts records with more links than could be read. */
export interface Link { from: Kind; field: Field; alias: string; shape: Shape; to: Kind[]; ends: Map<string, Set<string>>; cut: number }
export interface List { field: Field; shape: Shape; kinds: Kind[] }
/** A class: a type whose records can be told apart. */
export interface Kind {
  type: Type; label: string; iri: string;
  /** The field that holds the key, and what it is called in every query. */
  key: Field; id: string;
  /** What to ask for the name of a record, and for all of its attributes. */
  short: string; whole: string;
  attributes: Attribute[]; names: Attribute[]; code?: Attribute; about?: Attribute; links: Link[]; list?: List;
}

/** In order of preference. A field can also start with its type, such as `markerName`. */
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
/** Whether a field is called after a type, as `antibodies` is after Antibody or AntibodyNode. */
export const isCalledAfter = (field: string, type: string) => [type, type.replace(ENDING, "")].map(squash)
  .some(one => [one, one + "s", one + "es", one.replace(/y$/, "ies")].includes(squash(field)));
export const isOtherName = ({ name }: Attribute) => OTHER_NAMES.includes(squash(name));

export class Plan {
  readonly kinds: Kind[];
  readonly lists: List[];
  private readonly left = new Map<string, { count: number; names: Set<string> }>();
  private readonly byName = new Map<string, Kind>();
  private aliases = 0;

  constructor(private readonly types: Types, only?: string[], private readonly also: string[] = []) {
    this.choose(types.objects.filter(keyOf), only);
    this.lists = this.findLists();
    const listed = [...this.byName.values()].filter(({ list }) => list);
    if (!listed.length) throw new Unusable(["This API has no list of records that Procyon can read", ...[...this.leftOut].map(([reason, count]) => `${count} ${reason}`)].join(". It has "));
    for (const kind of listed) this.fill(kind, true);
    // A class without a list of its own is read where others link to it, but no further.
    const linked = [...new Set(listed.flatMap(({ links }) => links.flatMap(({ to }) => to)))].filter(({ list }) => !list);
    for (const kind of linked) {
      this.fill(kind, false);
      this.leave("classes that the API doesn't list. Records that nothing links to are missing", kind.type.name);
    }
    this.kinds = [...listed, ...linked];
  }

  leave(reason: string, name = "", count = 1) {
    const entry = this.left.get(reason) ?? { count: 0, names: new Set() };
    entry.count += count;
    if (name) entry.names.add(name);
    this.left.set(reason, entry);
  }

  get leftOut(): Map<string, number> {
    return new Map([...this.left].map(([reason, { count, names }]) => [names.size ? `${reason} (${some([...names])})` : reason, count]));
  }

  kind(name: unknown): Kind | undefined {
    return typeof name === "string" ? this.byName.get(name) : undefined;
  }

  /** A way to ask for one record by its key, such as `node(id: …)` or `antibody(id: …)`, and whether that can be of another class. */
  single({ type, key }: Kind): { field: Field; isMixed: boolean } | undefined {
    for (const field of this.types.roots) {
      const shape = this.types.shape(field);
      const isMixed = !!shape?.type.possibleTypes?.some(({ name }) => name === type.name);
      if (shape && !shape.many && (isMixed || shape.type === type) && argument(field, key.name) && !asksForMore({ ...field, args: field.args.filter(({ name }) => name !== key.name) })) return { field, isMixed };
    }
    return undefined;
  }

  private choose(types: Type[], only?: string[]) {
    const isShared = types.length > 1 && types.every(({ name }) => ENDING.test(name) && name.replace(ENDING, ""));
    const label = (type: Type) => words(isShared ? type.name.replace(ENDING, "") : type.name);
    const isMeant = (type: Type, name: string) => [type.name, label(type)].some(one => squash(one) === squash(name));
    const unknown = only?.find(name => !types.some(type => isMeant(type, name)));
    if (unknown !== undefined) throw new Unusable(`This API has no class ${unknown}. It has ${some(types.map(({ name }) => name))}`);
    for (const type of types) {
      if (only ? !only.some(name => isMeant(type, name)) : soundsPrivate(type.name)) {
        if (!only) this.leave("classes whose names sound private", type.name);
        continue;
      }
      this.byName.set(type.name, { type, label: label(type), iri: "", key: keyOf(type)!, id: this.alias(), short: "", whole: "", attributes: [], names: [], links: [] });
    }
  }

  /** The classes that a field can lead to. Several for an interface or a union. */
  private members(type: Type): Kind[] {
    return (type.possibleTypes ?? [type]).flatMap(({ name }) => this.byName.get(name) ?? []);
  }

  private alias = () => `a${this.aliases++}`;

  /** One list for each class: its own before a mixed one, one that is called after it, and pages before a whole list. */
  private findLists(): List[] {
    const lists = this.types.roots.flatMap((field): List[] => {
      const shape = this.types.shape(field);
      if (!shape || isPlain(shape.type)) return [];
      const kinds = this.members(shape.type);
      const holdsList = () => !keyOf(shape.type) && shape.type.fields?.some(part => { const inner = this.types.shape(part); return inner?.many && this.members(inner.type).length; });
      if (!shape.many) {
        if (holdsList()) this.leave("lists in pages of a kind that Procyon doesn't know", field.name);
      } else if (asksForMore(field, shape)) this.leave("lists that need an argument", field.name);
      else if (kinds.length) return [{ field, shape, kinds }];
      else if (shape.type.kind === "OBJECT" && !keyOf(shape.type)) this.leave("lists of things without an id", field.name);
      return [];
    });
    for (const kind of this.byName.values()) {
      const bare = (name: string) => name.replace(/^(all|list|get)(?=[A-Z_])|(Connection|List)$/g, "");
      const rank = ({ field, shape }: List) => 4 * Number(shape.type !== kind.type) + 2 * Number(!isCalledAfter(bare(field.name), kind.type.name)) + Number(!shape.pages);
      const [best, ...others] = lists.filter(({ kinds }) => kinds.includes(kind)).sort((a, b) => rank(a) - rank(b));
      kind.list = best;
      for (const { field, shape } of others) if (shape.type === kind.type) this.leave("lists of a class that was read from another list", field.name);
    }
    return lists.map(list => Object.assign(list, { kinds: list.kinds.filter(kind => kind.list === list) })).filter(({ kinds }) => kinds.length);
  }

  /** Sorts out what the fields of a class become. */
  private fill(kind: Kind, withLinks: boolean) {
    const whole = [`${kind.id}: ${kind.key.name}`], short = [...whole];
    for (const field of kind.type.fields!) {
      const name = `${kind.type.name}.${field.name}`, shape = this.types.shape(field);
      if (field.name === "id" || !shape) continue;
      if (soundsPrivate(field.name) && !this.also.includes(name)) {
        this.leave("fields whose names sound private", name);
        continue;
      }
      if (asksForMore(field, shape)) {
        this.leave("fields that need an argument", name);
        continue;
      }
      const alias = this.alias(), { type, many } = shape, asked = `${alias}: ${field.name}`;
      if (isPlain(type)) {
        const attribute = attributeOf(field, type, [alias]);
        kind.attributes.push(attribute);
        whole.push(asked);
        if (this.isAboutNames(kind, attribute)) short.push(asked);
      } else if (this.members(type).length) {
        if (withLinks) kind.links.push({ from: kind, field, alias, shape, to: this.members(type), ends: new Map(), cut: 0 });
      } else if (type.kind === "OBJECT" && !keyOf(type) && !many) {
        const parts = this.partsOf(field, type, alias);
        kind.attributes.push(...parts.map(({ attribute }) => attribute));
        if (parts.length) whole.push(`${asked} { ${parts.map(({ asked }) => asked).join(" ")} }`);
      } else {
        this.leave(keyOf(type) || type.possibleTypes ? "fields that lead to classes that are left out" : "lists of things without an id", name);
      }
    }
    const place = ({ name }: Attribute) => NAMES.findIndex(one => squash(name).endsWith(one));
    kind.names.sort((a, b) => place(a) - place(b));
    Object.assign(kind, { whole: whole.join(" "), short: short.join(" ") });
  }

  /** Something small that belongs to a record, such as an amount with its currency. */
  private partsOf(field: Field, type: Type, alias: string) {
    return type.fields!.flatMap(part => {
      const shape = this.types.shape(part), own = this.alias();
      if (!shape || !isPlain(shape.type) || asksForMore(part) || soundsPrivate(part.name)) return [];
      return [{ asked: `${own}: ${part.name}`, attribute: attributeOf({ ...part, name: `${field.name}_${part.name}` }, shape.type, [alias, own]) }];
    });
  }

  /** Keeps what gives a record its name, its short code and its text. True if a name can be made of it. */
  private isAboutNames(kind: Kind, attribute: Attribute): boolean {
    if (attribute.form !== "string") return false;
    const called = squash(attribute.name), own = squash(kind.type.name.replace(ENDING, ""));
    if (called === "description") kind.about = attribute;
    if (NAMES.some(name => called === name || called === own + name)) return kind.names.push(attribute) > 0;
    if (!CODES.test(snake(attribute.name))) return false;
    // A slug is made for addresses. Any other code is better known.
    if (!kind.code || /slug/i.test(kind.code.name)) kind.code = attribute;
    return true;
  }
}

function attributeOf({ name, description }: Field, type: Type, path: string[]): Attribute {
  const form = type.kind === "SCALAR" && FORMS.find(([pattern]) => pattern.test(type.name))?.[1] || "string";
  // People read what a value of an enum says about itself, if that is a name and not an explanation.
  const shown = new Map(type.enumValues?.map(({ name, description }) => [name, description && /^[^.\n]{1,60}$/.test(description) ? description : words(name)]));
  const read = (value: unknown): string[] => {
    if (Array.isArray(value)) return value.flatMap(read);
    if (value === null || value === undefined) return [];
    return [typeof value === "string" && !/json/i.test(type.name) ? shown.get(value) ?? value : asText(value)];
  };
  return { name, label: words(name), ...about({ description }), path, form, read, iri: "" };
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

export const about = ({ description }: { description: string | null }) => description?.trim() ? { description: description.trim().slice(0, 4096) } : {};
const some = (names: string[]) => names.length > 8 ? `${names.slice(0, 8).join(", ")} and ${names.length - 8} more` : names.join(", ");
