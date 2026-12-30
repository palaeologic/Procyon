/**
 * Names for GraphQL, made from the definitions a reader can see and from nothing else. The same
 * definitions always give the same names, whatever the records are, and no two names collide.
 */
import { ABOUT_TERMS, CHAIN, DOMAIN, RANGE, SUBCLASS, SUBPROPERTY, TYPE } from "../contract/release.ts";
import { CLASS, RELATIONSHIP, type Scope } from "./scope.ts";

/** A relationship from its start, against its direction, or as an attribute. */
export type Way = "out" | "in" | "value";

/** Terms that describe the ontology itself. */
const META: readonly string[] = [TYPE, SUBCLASS, SUBPROPERTY, DOMAIN, RANGE, CHAIN, ...ABOUT_TERMS];
const TYPES = ["Query", "Mutation", "Subscription", "Record", "OtherRecord", "RecordList", "RecordLinks", "RecordLink", "RecordLinkWhere",
  "Value", "ValueWhere", "Kind", "Fact", "Reason", "Note", "Int", "Float", "String", "Boolean", "ID", "record", "records"];
const FIELDS = ["id", "label", "code", "description", "type", "className", "notes"];

/** Everything that is named after one class, and after one relationship. */
const typeForms = (name: string) => [name, "Other" + name, ...["List", "Links", "Link", "Where", "LinkWhere"].map(end => name + end), listName(name)];
const fieldForms = (name: string) => [name, inverse(name), name + "Values", name + "Links"];
const inverse = (name: string) => "inverse" + capital(name);

export class Names {
  readonly classes: number[];
  readonly relationships: number[];
  private readonly types = new Map<number, string>();
  private readonly full = new Map<number, string>();
  /** Names without the class in front, by relationship and by the end they are for. */
  private readonly short = { out: new Map<number, string>(), in: new Map<number, string>() };
  /** Classes that the definition of a relationship ties each of its ends to, narrower ones included. */
  private readonly ends = { out: new Map<number, Set<number>>(), in: new Map<number, Set<number>>() };

  constructor(private readonly scope: Scope) {
    const { ids, labels, category } = scope.at;
    const terms = (wanted: number) => [...ids.keys()].filter(item => category[item] === wanted && !META.includes(ids[item])).sort((a, b) => ids[a] < ids[b] ? -1 : 1);
    this.classes = terms(CLASS);
    this.relationships = terms(RELATIONSHIP);
    const [types, fields] = [new Set(TYPES), new Set(FIELDS)];
    for (const item of this.classes) this.types.set(item, claim(types, candidates(ids[item], labels[item]), typeForms));
    for (const item of this.relationships) this.full.set(item, claim(fields, candidates(ids[item], labels[item]).map(small), fieldForms));

    for (const [end, declared] of [["out", DOMAIN], ["in", RANGE]] as const) {
      const claims = new Map<string, number[]>();
      for (const item of this.relationships) {
        this.ends[end].set(item, new Set(this.declared(item, declared).flatMap(one => {
          const marks = scope.within(ids[one]);
          return this.classes.filter(narrower => marks[narrower]);
        })));
        // `Antibody_target` can be called `target` where only one relationship would have that name.
        const owner = this.declared(item, DOMAIN).find(one => ids[item].startsWith(ids[one] + "_"));
        const name = owner === undefined ? "" : small(joined(ids[item].slice(ids[owner].length + 1)));
        if (name && fieldForms(name).every(form => !fields.has(form))) claims.set(name, [...claims.get(name) ?? [], item]);
      }
      const apart = (a: number, b: number) => a === b || ![...this.ends[end].get(a)!].some(one => this.ends[end].get(b)!.has(one));
      for (const [name, items] of claims) for (const item of items) if (items.every(other => apart(item, other))) this.short[end].set(item, name);
    }
  }

  /** Classes that a definition names as the domain or range. */
  declared(relationship: number, term: typeof DOMAIN | typeof RANGE): number[] {
    const { scope } = this;
    const predicate = scope.find(term);
    if (predicate === undefined) return [];
    const [start, end] = scope.along(relationship, "out", predicate);
    return Array.from(scope.at.edges.subarray(start, end), edge => scope.neighbour(edge));
  }

  /** Whether the definitions call it an attribute. A range that is a datatype is kept as a value, because it isn't a class. */
  leadsToValue(relationship: number): boolean {
    const { at } = this.scope;
    return at.valuePredicate.subarray(at.firstValue[relationship], at.firstValue[relationship + 1]).includes(this.scope.find(RANGE) ?? -1);
  }

  /** Whether the definitions say that records of this class can be at this end. */
  fits(relationship: number, way: Way, type: number): boolean {
    return this.ends[way === "in" ? "in" : "out"].get(relationship)!.has(type);
  }

  type(item: number): string {
    return this.types.get(item)!;
  }

  list(item: number): string {
    return listName(this.type(item));
  }

  /** `fits` as above. `second` when a relationship leads to records as well as values, and this is the less usual way. */
  field(relationship: number, way: Way, fits: boolean, second = false): string {
    const name = fits && this.short[way === "in" ? "in" : "out"].get(relationship) || this.full.get(relationship)!;
    if (way === "in") return inverse(name);
    return second ? name + (way === "value" ? "Values" : "Links") : name;
  }
}

/** The first name that is free with everything derived from it, or else the first one with a number. */
function claim(taken: Set<string>, names: string[], forms: (name: string) => string[]): string {
  const free = (name: string) => forms(name).every(form => !taken.has(form));
  let name = names.find(free);
  for (let n = 2; name === undefined; n++) if (free(names[0] + n)) name = names[0] + n;
  for (const form of forms(name)) taken.add(form);
  return name;
}

/** An identifier such as `HelperTCell` says more than its label. One such as `CL_0000084`, or a digest, says nothing. */
function candidates(id: string, label: string): string[] {
  const readable = !/^x[\w-]{22}$/.test(id) && !/^[A-Za-z]*[_-]?\d+$/.test(id);
  const names = [...readable ? [id] : [], label, id].map(joined).filter(Boolean);
  return names.length ? names : ["Term"];
}

/** `added_on` and "Added on" both become `AddedOn`. Letters that GraphQL doesn't allow are left out. */
function joined(text: string): string {
  const name = text.normalize("NFKD").replace(/\p{M}+/gu, "").split(/[^A-Za-z0-9]+/).filter(Boolean).map(capital).join("");
  return /^\d/.test(name) ? "_" + name : name;
}

const capital = (name: string) => name.slice(0, 1).toUpperCase() + name.slice(1);
/** `TCell` becomes `tCell`, and `HLAType` becomes `hlaType`. */
const small = (name: string) => name.replace(/^[A-Z]+(?=[A-Z][a-z]|\d|$)|^[A-Z]/, start => start.toLowerCase());

/** Plural as in English. It only has to be easy to guess. */
function listName(type: string): string {
  const name = small(type);
  if (/(ies|series|data)$/i.test(name)) return name;
  if (/[^aeiou]y$/i.test(name)) return name.slice(0, -1) + "ies";
  return name + (/(s|x|z|ch|sh)$/i.test(name) ? "es" : "s");
}
