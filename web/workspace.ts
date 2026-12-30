/** What is on the canvas and how it got there. Every change gives a new workspace, so undo is a list of old ones. */
import { LIMITS, type Fact, type Filters, type Group, type Inputs, type Item, type Reason, type Reply } from "../contract/explorer";
import type { Layout, Step, View } from "../contract/session";
import { arrange, settle, type Pair, type Position } from "./layout";

export type Plan = Omit<Step, "pages">;

/** One relationship of one item, as far as it has been opened. */
export interface Expansion {
  plan: Plan;
  facts: Fact[];
  /** Distinct neighbours shown so far, and how many there are. */
  shown: number;
  total?: number;
  next?: string;
  reason?: Reason;
}

/** How the same records are shown. */
export type Shown = "graph" | "table" | "map";

/** A path on the graph, and all that are just as short and were found with it. `more` says that there are others still. */
export interface Path { input: Inputs["path"]; facts: Fact[]; choices: Fact[][]; more: boolean }

export interface Workspace {
  seed: Item;
  expansions: Expansion[];
  path?: Path;
  evidence?: { id: string; facts: Fact[] };
  hidden: ReadonlySet<string>;
  layout: Layout;
  positions: ReadonlyMap<string, Position>;
  /** Items the reader dragged somewhere. */
  moved: ReadonlySet<string>;
}

export const isItem = (object: Fact["object"]): object is Item => "category" in object;
export const nameOf = (object: Fact["object"]) => isItem(object) ? object.label : object.value;
export const keyOf = ({ id, predicate, direction, type, origin, kind }: Plan) =>
  JSON.stringify([id, predicate, direction, type, origin, kind]);
export const planFor = (id: string, { predicate, direction }: Group, filters: Filters): Plan =>
  ({ id, predicate: predicate.id, direction, ...filters });

export interface Contents {
  items: Item[];
  facts: Fact[];
  /** Relationships with more to show, drawn as a place of their own. */
  more: { id: string; expansion: Expansion; left?: number }[];
}
const known = new WeakMap<Workspace, Contents>();

/** Everything visible, once each, in the order it was added. */
export function contents(work: Workspace): Contents {
  const found = known.get(work);
  if (found) return found;
  const items = new Map([[work.seed.id, work.seed]]);
  const facts = new Map<string, Fact>();
  for (const fact of [...work.expansions.flatMap(({ facts }) => facts), ...work.path?.facts ?? [], ...work.evidence?.facts ?? []]) {
    if (!isItem(fact.object) || work.hidden.has(fact.subject.id) || work.hidden.has(fact.object.id)) continue;
    facts.set(fact.id, fact);
    for (const item of [fact.subject, fact.object]) if (!items.has(item.id)) items.set(item.id, item);
  }
  const more = work.expansions.filter(({ next, plan }) => next && items.has(plan.id)).map(expansion => ({
    id: "more:" + keyOf(expansion.plan), expansion,
    left: expansion.total === undefined ? undefined : expansion.total - expansion.shown,
  }));
  const result = { items: [...items.values()], facts: [...facts.values()], more };
  known.set(work, result);
  return result;
}

function network(work: Workspace): { ids: string[]; pairs: Pair[] } {
  const { items, facts, more } = contents(work);
  return {
    ids: [...items.map(({ id }) => id), ...more.map(({ id }) => id)],
    pairs: [
      ...facts.map(({ subject, object }): Pair => [subject.id, (object as Item).id]),
      ...more.map(({ id, expansion }): Pair => [expansion.plan.id, id]),
    ],
  };
}

/** Gives newcomers a place. Everything else stays where the reader left it. */
function place(work: Workspace): Workspace {
  const { ids, pairs } = network(work);
  return { ...work, positions: settle(work.positions, work.seed.id, ids, pairs) };
}

export function start(seed: Item, layout: Layout = "radial"): Workspace {
  return { seed, expansions: [], hidden: new Set(), layout, positions: new Map([[seed.id, { x: 0, y: 0 }]]), moved: new Set() };
}

export const opened = (work: Workspace, plan: Plan) => work.expansions.find(one => keyOf(one.plan) === keyOf(plan));

/** How many more records the graph can take from this relationship. */
export function roomFor(work: Workspace, plan: Plan): number {
  if (!opened(work, plan) && work.expansions.length >= LIMITS.steps) return 0;
  return Math.max(LIMITS.graph - contents(work).items.length, 0);
}

export function expand(work: Workspace, plan: Plan, reply: Reply<"expand">): Workspace {
  const edges = reply.data?.edges ?? [];
  const end = (fact: Fact) => plan.direction === "in" ? fact.subject.id : (fact.object as Item).id;
  const before = opened(work, plan);
  const others = work.expansions.filter(one => one !== before);
  // Asking for something again brings back what was taken off the canvas.
  const arriving = new Set(edges.map(end));
  const hidden = new Set([...work.hidden].filter(id => !arriving.has(id)));
  let { facts, shown } = before ?? { facts: [], shown: 0 };
  // Neighbours take their places one page at a time, however many came at once. A view that is
  // opened again then looks the way it did.
  for (let from = 0, to = 0; from < edges.length; from = to) {
    const page = new Set<string>();
    while (to < edges.length && (page.size < LIMITS.page || page.has(end(edges[to])))) page.add(end(edges[to++]));
    facts = [...facts, ...edges.slice(from, to)];
    shown += page.size;
    const { next, reason } = to < edges.length ? { next: "on its way", reason: "page" as const } : reply;
    work = place({ ...work, hidden, expansions: [...others, { plan, facts, shown, total: reply.total, next, reason }] });
  }
  return work;
}

/** Takes one opened relationship off again. What other relationships brought in stays. */
export function collapse(work: Workspace, plan: Plan): Workspace {
  return place({ ...work, expansions: work.expansions.filter(one => keyOf(one.plan) !== keyOf(plan)) });
}

/** The first of the paths in an answer, if there is one. */
export function firstPath(input: Inputs["path"], { data, truncated }: Reply<"path">): Path | undefined {
  const choices = data?.paths ?? [];
  return choices.length ? { input, facts: choices[0], choices, more: truncated } : undefined;
}

export function showPath(work: Workspace, path: Path): Workspace {
  const hidden = new Set([...work.hidden].filter(id => !path.facts.some(({ subject, object }) => [subject.id, (object as Item).id].includes(id))));
  // Without the last path first, or what both have in common would keep a place that only suited that one.
  return place({ ...place({ ...work, path: undefined }), hidden, path });
}

/** One record of a path, and the link to the next one. `onward` says that the link was recorded in this direction. */
export interface Stop { item: Item; fact?: Fact; onward?: boolean }

/** A path in the order someone walks it, whichever way each link was recorded. */
export function stopsOf({ input, facts }: Pick<Path, "input" | "facts">): Stop[] {
  let at = input.from;
  const stops = facts.map((fact): Stop => {
    const [subject, object] = [fact.subject, fact.object as Item];
    const onward = subject.id === at;
    at = onward ? object.id : subject.id;
    return { item: onward ? subject : object, fact, onward };
  });
  const { fact, onward } = stops.at(-1)!;
  return [...stops, { item: onward ? fact!.object as Item : fact!.subject }];
}

/** Puts the recorded links behind a calculated one on the canvas. The definitions behind it have a page of their own. */
export function showEvidence(work: Workspace, id: string, premises: Fact[]): Workspace {
  const facts = premises.filter(({ subject, object }) => [subject, object].every(end => isItem(end) && end.category === "entity"));
  return place({ ...work, evidence: { id, facts } });
}

export function hide(work: Workspace, id: string): Workspace {
  return id === work.seed.id ? work : place({ ...work, hidden: new Set([...work.hidden, id]) });
}

export function move(work: Workspace, id: string, position: Position): Workspace {
  return { ...work, positions: new Map(work.positions).set(id, position), moved: new Set([...work.moved, id]) };
}

export function relayout(work: Workspace, layout: Layout): Workspace {
  const { ids, pairs } = network(work);
  return { ...work, layout, positions: arrange(layout, work.seed.id, ids, pairs), moved: new Set() };
}

/** Instructions to build this workspace again. No labels, no counts and no results. */
export function toView(work: Workspace, shown: Shown): View {
  const positions = [...work.moved].flatMap(id => {
    const at = work.positions.get(id);
    return at && !id.startsWith("more:") ? [[id, [Math.round(at.x), Math.round(at.y)]] as const] : [];
  });
  return {
    v: 1, seed: work.seed.id, layout: work.layout, table: shown === "table", ...(shown === "map" ? { map: true } : {}), steps: work.expansions.map(({ plan, shown }) => ({ ...plan, pages: Math.ceil(shown / LIMITS.page) })),
    ...(work.path ? { path: work.path.input } : {}), ...(work.evidence ? { evidence: work.evidence.id } : {}),
    ...(positions.length ? { positions: Object.fromEntries(positions) } : {}),
    ...(work.hidden.size ? { hidden: [...work.hidden] } : {}),
  };
}

export type Ask = <K extends keyof Inputs>(op: K, input: Inputs[K]) => Promise<Reply<K>>;

/**
 * Follows a view's instructions on today's data. A step that no longer leads anywhere is
 * skipped. Undefined when the start is gone.
 */
export async function replay(view: View, ask: Ask): Promise<Workspace | undefined> {
  const seed = (await ask("describe", { id: view.seed, limit: 1 })).data?.item;
  if (!seed) return undefined;
  let work = start(seed);
  for (const { pages, ...plan } of view.steps) {
    let left = pages * LIMITS.page, cursor: string | undefined;
    do {
      const limit = Math.min(left, roomFor(work, plan), LIMITS.maxPage);
      const reply = limit ? await ask("expand", { ...plan, cursor, limit }) : undefined;
      if (!reply?.data?.edges.length) break;
      work = expand(work, plan, reply);
      left -= reply.returned;
      cursor = reply.next;
    } while (cursor && left > 0);
  }
  const path = view.path && firstPath(view.path, await ask("path", view.path));
  if (path) work = showPath(work, path);
  if (view.evidence) {
    const proof = (await ask("explain", { id: view.evidence })).data?.proof;
    if (proof) work = showEvidence(work, view.evidence, proof.premises);
  }
  work = place({ ...work, hidden: new Set(view.hidden) });
  if (view.layout !== "radial") work = relayout(work, view.layout);
  for (const [id, [x, y]] of Object.entries(view.positions ?? {})) if (work.positions.has(id)) work = move(work, id, { x, y });
  return work;
}
