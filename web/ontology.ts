/** The classes and links of an ontology, grouped and ordered the way people look for them. */
import type { ClassTerm, Item, Outputs, RelationshipTerm } from "../contract/explorer";
import type { Origin } from "./data";
import { gather } from "./drawing";
import { fold } from "./question";

/** What one source describes, or several that describe the same. Without a title it is everything there is. */
export interface Section { title?: string; classes: ClassTerm[]; top: ClassTerm[]; links: RelationshipTerm[] }
export interface Ontology {
  classes: Map<string, ClassTerm>;
  links: Map<string, RelationshipTerm>;
  /** The classes right below each class. */
  narrower: Map<string, ClassTerm[]>;
  sections: Section[];
  /** Links that can start and end anywhere. */
  loose: RelationshipTerm[];
  /** Which section a class or link is in. */
  home: Map<string, Section>;
}

export function readOntology({ classes: all, relationships }: Pick<Outputs["schema"], "classes" | "relationships">, origins: Origin[]): Ontology {
  const classes = new Map(all.map(term => [term.item.id, term])), links = new Map(relationships.map(term => [term.item.id, term]));
  const narrower = new Map(all.map(({ item }): [string, ClassTerm[]] => [item.id, []]));
  for (const term of all) for (const id of term.broader) if (id !== term.item.id) narrower.get(id)?.push(term);
  const families = gather(all, all.flatMap(term => term.broader.flatMap(id => classes.has(id) ? [[term, classes.get(id)!] as [ClassTerm, ClassTerm]] : [])));
  const sources = sourcesOf(all, families, origins);
  // One source has no need of its name, and with a source for each class the names would say everything twice.
  const isPlain = sources.filter(({ title }) => title !== UNUSED).length < 2 || sources.every(({ classes }) => classes.length === 1);
  const sections = (isPlain ? [{ title: undefined, classes: all }] : sources).map((source): Section => ({ ...source, top: topOf(source.classes, classes, narrower), links: [] }));
  const home = new Map(sections.flatMap(section => section.classes.map(({ item }) => [item.id, section])));
  const loose: RelationshipTerm[] = [], ontology = { classes, links, narrower, sections, loose, home };
  for (const link of relationships) {
    const { from, to } = endsOf(ontology, link), section = isPlain ? sections[0] : [...from, ...to].flatMap(id => home.get(id) ?? [])[0];
    (section?.links ?? loose).push(link);
    if (section) home.set(link.item.id, section);
  }
  return ontology;
}

/** The title for classes that no source has records of. */
export const UNUSED = "Only in the definitions";
/**
 * The sources, each with the families of classes that it is about. A family goes to the source with
 * the largest part of its own records in it, so that a large source doesn't take over a family that
 * it only touches. Sources with at least half of their records in the same families count as one.
 */
function sourcesOf(all: ClassTerm[], families: ClassTerm[][], origins: Origin[]): { title: string; classes: ClassTerm[] }[] {
  const places = new Map(families.flatMap((family, i) => family.map(({ item }) => [item.id, i])));
  const sources: { names: string[]; shares: number[] }[] = [];
  for (const { name, classes } of origins) {
    const shares = families.map(() => 0), records = classes.reduce((sum, { count }) => sum + count, 0);
    for (const { item, count } of classes) if (places.has(item.id)) shares[places.get(item.id)!] += count / records;
    const same = sources.find(source => shares.reduce((sum, share, i) => sum + Math.min(share, source.shares[i]), 0) >= 0.5);
    if (same) same.names.push(name);
    else sources.push({ names: [name], shares });
  }
  const homes = families.map((_, i) => sources.filter(({ shares }) => shares[i]).sort((a, b) => b.shares[i] - a.shares[i])[0]);
  return [...sources, undefined].map(source => {
    const [first, ...others] = source?.names ?? [UNUSED], own = new Set(families.filter((_, i) => homes[i] === source).flat());
    return { title: others.length < 2 ? [first, ...others].join(" and ") : `${first} and ${others.length} more`, classes: all.filter(term => own.has(term)) };
  }).filter(({ classes }) => classes.length);
}

/** Classes that nothing is above, and one of each circle of classes that are kinds of each other. */
function topOf(own: ClassTerm[], classes: Ontology["classes"], narrower: Ontology["narrower"]): ClassTerm[] {
  const top = own.filter(({ item, broader }) => !broader.some(id => id !== item.id && classes.has(id))), reached = new Set(top);
  const reach = () => { for (const { item } of reached) for (const term of narrower.get(item.id)!) reached.add(term); };
  reach();
  for (const term of own) if (!reached.has(term)) { top.push(term); reached.add(term); reach(); }
  return top;
}

/** Where a link starts and ends. If it doesn't say, a broader link may: what holds for that one holds for all its kinds. */
export function endsOf({ links }: Pick<Ontology, "links">, link: RelationshipTerm, seen = new Set<string>()): { from: string[]; to: string[] } {
  seen.add(link.item.id);
  const above = link.broader.flatMap(id => links.has(id) && !seen.has(id) ? [endsOf({ links }, links.get(id)!, seen)] : []);
  const first = (side: "from" | "to") => link[side].length ? link[side] : above.find(ends => ends[side].length)?.[side] ?? [];
  return { from: first("from"), to: first("to") };
}

/** One line of the tree. A class with several broader ones is below each of them, so its way from the top tells the lines apart. */
export interface Row { path: string; term: ClassTerm; level: number; /** Undefined if there is nothing to open. */ open?: boolean }

export function rowsOf({ narrower }: Ontology, top: ClassTerm[], open: ReadonlySet<string>): Row[] {
  const rows: Row[] = [];
  const add = (terms: ClassTerm[], above: string[]) => {
    for (const term of terms) {
      const way = [...above, term.item.id], path = way.join(" "), kinds = narrower.get(term.item.id)!.filter(({ item }) => !way.includes(item.id));
      rows.push({ path, term, level: above.length, open: kinds.length ? open.has(path) : undefined });
      if (open.has(path)) add(kinds, way);
    }
  };
  add(top, []);
  return rows;
}

/** What is open at first: as many levels as fit into this many lines. */
export function openAtFirst(ontology: Ontology, most: number): ReadonlySet<string> {
  const rows = (open: ReadonlySet<string>) => ontology.sections.flatMap(({ top }) => rowsOf(ontology, top, open));
  for (let open: ReadonlySet<string> = new Set<string>(), now = rows(open); ;) {
    const next = new Set(now.flatMap(({ path, open }) => open === undefined ? [] : [path]));
    if (next.size === open.size || (now = rows(next)).length > most) return open;
    open = next;
  }
}

/** The way from the top of the tree to a class. */
export function wayTo({ classes, home }: Ontology, id: string): string[] {
  const way = [id];
  for (let term = classes.get(id); term && !home.get(id)!.top.includes(term);) {
    const above = term.broader.find(other => classes.has(other) && !way.includes(other));
    if (above) way.unshift(above);
    term = above ? classes.get(above) : undefined;
  }
  return way;
}

/** Terms whose name holds the text. Names that start with it come first, and then those with a word that does. */
export function search<T extends { item: Item }>(terms: Iterable<T>, text: string): T[] {
  const wanted = fold(text.trim());
  const found = [...terms].flatMap(term => {
    const name = fold(term.item.label), at = name.indexOf(wanted);
    return at < 0 ? [] : [{ term, place: name === wanted ? 0 : at === 0 ? 1 : name.includes(" " + wanted) ? 2 : 3 }];
  });
  return found.sort((a, b) => a.place - b.place).map(({ term }) => term);
}

/** Up to this many classes are all drawn. Of more than that, only a few are, or nobody could read them. */
export const ALL = 100;
export const FEW = 40;

/** Classes to draw: all, or those with the most records, or what is selected and its neighbours. `left` says how many of these there was no room for. */
export function pick(ontology: Ontology, selected?: string): { ids: Set<string>; left: number; around?: Item } {
  const { classes, links, narrower } = ontology;
  if (classes.size <= ALL) return { ids: new Set(classes.keys()), left: 0 };
  // Of two classes with the same number of records, the broader one goes first.
  const most = (ids: Iterable<string>) => [...new Set(ids)].flatMap(id => classes.has(id) ? [{ id, records: classes.get(id)!.records, level: wayTo(ontology, id).length }] : [])
    .sort((a, b) => b.records - a.records || a.level - b.level).map(({ id }) => id);
  const link = selected === undefined ? undefined : links.get(selected), term = selected === undefined ? undefined : classes.get(selected);
  if (!link && !term) return { ids: new Set(most(classes.keys()).slice(0, FEW)), left: 0 };
  const { from, to } = link ? endsOf(ontology, link) : { from: [], to: [] };
  const linked = term && [...links.values()].flatMap(one => { const { from, to } = endsOf(ontology, one); return [...from.includes(selected!) ? to : [], ...to.includes(selected!) ? from : []]; });
  // First what is always there, then as many narrower classes as there is room for.
  const fixed = [...new Set(term ? [selected!, ...most(term.broader), ...most(linked!)] : most([...from, ...to]))], ids = [...new Set([...fixed, ...term ? most(narrower.get(selected!)!.map(({ item }) => item.id)) : []])];
  if (!ids.length) return pick(ontology);
  return { ids: new Set(ids.slice(0, FEW)), left: Math.max(ids.length - FEW, 0), around: (term ?? link)!.item };
}

/** A line in the drawing: a link between two classes, or without `link` a class and a broader one. */
export interface Tie { id: string; from: string; to: string; link?: Item }

/** Everything that ties two of these classes to each other. */
export function tiesOf({ classes, links }: Ontology, ids: ReadonlySet<string>): Tie[] {
  const kinds = [...ids].flatMap(from => classes.get(from)!.broader.map((to): Tie => ({ id: `${from} ${to}`, from, to }))).filter(({ from, to }) => from !== to);
  const own = [...links.values()].flatMap(({ item, from, to, literal }) => literal ? [] : from.flatMap(a => to.map((b): Tie => ({ id: `${item.id} ${a} ${b}`, from: a, to: b, link: item }))));
  return [...new Map([...kinds, ...own].filter(({ from, to }) => ids.has(from) && ids.has(to)).map(tie => [tie.id, tie])).values()];
}

/** What to mark in the drawing: a class with its ties and the classes at their other ends, or every place where a link is. */
export function marksOf(ontology: Ontology, ties: Tie[], selected?: string): { ids: Set<string>; chosen: Set<string> } | undefined {
  const link = ontology.links.get(selected ?? "");
  if (ontology.classes.has(selected ?? "")) return { ids: withEnds([selected!], ties.filter(({ from, to }) => from === selected || to === selected)), chosen: new Set([selected!]) };
  if (!link) return undefined;
  let own = ties.filter(tie => tie.link?.id === selected);
  if (!own.length) {
    // A link that doesn't say where it is, is where the broader one is.
    const { from, to } = endsOf(ontology, link);
    own = ties.filter(tie => link.broader.includes(tie.link?.id ?? "") && from.includes(tie.from) && to.includes(tie.to));
  }
  return own.length ? { ids: withEnds([], own), chosen: new Set(own.map(({ id }) => id)) } : undefined;
}
const withEnds = (ids: string[], ties: Tie[]) => new Set([...ids, ...ties.flatMap(({ id, from, to }) => [id, from, to])]);
