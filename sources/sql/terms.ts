/** What the classes, links and attributes of a mapping mean, as definitions that Explorer can show. It needs no database. */
import type { Count, Fact, Item, Outputs } from "../../contract/explorer.ts";
import { DOMAIN, RANGE, SUBCLASS, TYPE } from "../../contract/release.ts";
import { digest } from "../../engine/digest.ts";
import { sortKey } from "../../engine/text.ts";
import type { Holds } from "../../engine/totals.ts";
import type { Class, Model } from "./mapping.ts";

/** The same words that release gives them. */
const STANDARD: Record<string, [label: string, description: string]> = {
  [TYPE]: ["Type", "The class a record belongs to."],
  [SUBCLASS]: ["Kind of", "Everything in the first class also belongs to the second, broader class."],
  [DOMAIN]: ["Starts from", "The class of any record that a link of this relationship starts from."],
  [RANGE]: ["Leads to", "The class of any record, or the kind of value, that this relationship leads to."],
};

/** The order of released data: names with their numbers by size, and then identifiers. */
export const byName = (a: { id: string; label: string }, b: { id: string; label: string }) => {
  const [x, y] = [sortKey(a.label), sortKey(b.label)];
  return x < y ? -1 : x > y ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
};

/** A value in a statement gets a short mark in place of an identifier, as in released data. */
export function valueFact(graph: string, subject: Item, predicate: Item, value: string, datatype = ""): Fact {
  const mark = "~" + digest([value, datatype, ""].join("\n")).slice(0, 16);
  return { id: [graph, subject.id, predicate.id, mark].join("/"), graph, kind: "Original", subject, predicate, object: { value, ...(datatype ? { datatype } : {}) } };
}
export const linkFact = (graph: string, subject: Item, predicate: Item, object: Item): Fact =>
  ({ id: [graph, subject.id, predicate.id, object.id].join("/"), graph, kind: "Original", subject, predicate, object });

export class Terms {
  readonly items = new Map<string, Item>();
  private readonly links: Fact[] = [];
  private readonly values: Fact[] = [];
  /** Both in the order of their names. */
  private readonly classes: Class[];
  private readonly relationships: { id: string; label: string; from: string[]; to: string[]; literal: boolean }[];

  /** `first` is the graph that the standard relationships belong to. */
  constructor(model: Model, first: string) {
    const add = (category: Item["category"], graph: string, { id, label, description }: { id: string; label: string; description?: string }) =>
      this.items.set(id, { id, label, category, typeLabel: category === "class" ? "Class" : "Relationship", ...(description ? { description } : {}), graph });
    for (const one of model.classes) {
      add("class", one.source, one);
      for (const attribute of one.attributes) add("relationship", one.source, attribute);
    }
    for (const link of model.links) add("relationship", link.from.source, link);
    const state = (graph: string, subject: string, predicate: string, object: string) => {
      if (!this.items.has(predicate)) add("relationship", first, { id: predicate, label: STANDARD[predicate][0], description: STANDARD[predicate][1] });
      this.links.push(linkFact(graph, this.item(subject), this.item(predicate), this.item(object)));
    };
    if (model.classes.length) add("relationship", first, { id: TYPE, label: STANDARD[TYPE][0], description: STANDARD[TYPE][1] });
    for (const { id, source, broader, attributes } of model.classes) {
      if (broader) state(source, id, SUBCLASS, broader.id);
      for (const attribute of attributes) state(source, attribute.id, DOMAIN, id);
    }
    for (const { id, from, to } of model.links) {
      state(from.source, id, DOMAIN, from.id);
      state(from.source, id, RANGE, to.id);
    }
    for (const { source, attributes } of model.classes) {
      if (attributes.length && !this.items.has(RANGE)) add("relationship", first, { id: RANGE, label: STANDARD[RANGE][0], description: STANDARD[RANGE][1] });
      for (const { id, datatype } of attributes) this.values.push(valueFact(source, this.item(id), this.item(RANGE), datatype));
    }
    this.classes = [...model.classes].sort(byName);
    this.relationships = [
      ...model.classes.flatMap(({ id: owner, attributes }) => attributes.map(({ id, label }) => ({ id, label, from: [owner], to: [], literal: true }))),
      ...model.links.map(({ id, label, from, to }) => ({ id, label, from: [from.id], to: [to.id], literal: false })),
    ].sort(byName);
  }

  item(id: string): Item {
    return this.items.get(id)!;
  }

  /** Statements that start from a term, then those that lead to it, each by relationship and name. */
  definitions(id: string): Fact[] {
    const sides = [this.links.filter(({ subject }) => subject.id === id), this.links.filter(({ object }) => (object as Item).id === id)];
    const other = (fact: Fact, side: number) => side ? fact.subject : fact.object as Item;
    return [
      ...sides.flatMap((facts, side) => facts.sort((a, b) => byName(a.predicate, b.predicate) || byName(other(a, side), other(b, side)))),
      ...this.values.filter(({ subject }) => subject.id === id),
    ];
  }

  schema(records: ReadonlyMap<string, number>, links: ReadonlyMap<string, number>, contents: ReadonlyMap<string, Holds> = new Map(), places = 0): Outputs["schema"] {
    return {
      classes: this.classes.map(({ id, broader }) => ({ item: this.item(id), broader: broader ? [broader.id] : [], records: records.get(id) ?? 0 })),
      relationships: this.relationships.map(({ id, from, to, literal }) => ({ item: this.item(id), broader: [], from, to, links: links.get(id) ?? 0, literal, ...(contents.has(id) ? { holds: contents.get(id) } : {}) })),
      rules: [], places,
    };
  }

  /** Classes that have records, with how many. */
  counts(records: ReadonlyMap<string, number>): Count[] {
    return this.classes.map(({ id }) => ({ item: this.item(id), count: records.get(id) ?? 0 })).filter(({ count }) => count > 0);
  }
}
