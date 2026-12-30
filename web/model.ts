import type { Fact, Group, Item, Filters, Inputs, Reply } from "../contract";
import type { View } from "../extras/client";

export type Layout = "radial" | "layers" | "grid";
export type Position = { x: number; y: number };
export type Step = View["steps"][number];
export type Plan = Omit<Step, "pages">;
export type Progress = {
  plan: Plan;
  next?: string;
  shown: number;
  total?: number;
  incomplete: boolean;
};
export interface Workspace {
  seed: Item;
  nodes: Item[];
  edges: Fact[];
  steps: Step[];
  pages: Map<string, Progress>;
  layout: Layout;
  positions: Map<string, Position>;
  path?: Inputs["path"];
  evidence?: string;
}

export function start(seed: Item, layout: Layout = "radial"): Workspace {
  return { seed, layout, nodes: [seed], edges: [], steps: [], pages: new Map(), positions: new Map() };
}

export function planFor(id: string, group: Group, filters: Filters): Plan {
  return { id, predicate: group.predicate.id, direction: group.direction, ...filters };
}

export function keyFor({ id, predicate, direction, type, origin }: Plan) {
  return JSON.stringify([id, predicate, direction, type, origin]);
}

export function include(state: Workspace, facts: Fact[]): Workspace {
  const edges = new Map(state.edges.map(f => [f.id, f]));
  const nodes = new Map(state.nodes.map(node => [node.id, node]));
  for (const fact of facts) {
    nodes.set(fact.subject.id, fact.subject);
    if (typeof fact.object !== "string") {
      edges.set(fact.id, fact);
      nodes.set(fact.object.id, fact.object);
    }
  }
  return { ...state, nodes: [...nodes.values()], edges: [...edges.values()] };
}

export function append(state: Workspace, plan: Plan, page: Reply<"expand">): Workspace {
  if (!page.data) return state;
  const key = keyFor(plan);
  const known = state.pages.get(key);
  const prev = state.steps.find(step => keyFor(step) === key);
  const pages = new Map(state.pages);
  // One neighbour may have several distinct pieces of evidence on a single page.
  const neighbours = new Set(page.data.edges.map(edge => plan.direction === "in"
    ? edge.subject.id : typeof edge.object === "string" ? edge.object : edge.object.id));
  pages.set(key, {
    plan, next: page.next, shown: (known?.shown ?? 0) + neighbours.size,
    total: page.total, incomplete: !page.complete,
  });
  const steps = state.steps.filter(step => keyFor(step) !== key);
  steps.push({ ...plan, pages: (prev?.pages ?? 0) + 1 });
  return { ...include(state, page.data.edges), steps, pages };
}

export function toView(state: Workspace | undefined, table: boolean): View {
  return {
    seed: state?.seed.id ?? "", layout: state?.layout ?? "radial",
    table, steps: state?.steps ?? [], path: state?.path, evidence: state?.evidence,
  };
}

export function fitLabel(text: string, length = 32) {
  return text.length > length ? text.slice(0, length - 1) + "…" : text;
}

export function label(value: Item | string) {
  return typeof value === "string" ? value : value.label;
}

export function sentence(fact: Fact) {
  return [fact.subject.label, fact.predicate.label, label(fact.object)].join(" → ");
}

export function typeOf(item: Item) {
  return item.category === "entity" ? item.type : item.category;
}

export function coordinates(state: Workspace): Map<string, Position> {
  const { nodes, edges, layout } = state;
  const positions = new Map<string, Position>();
  if (layout === "grid") {
    const n = Math.ceil(Math.sqrt(nodes.length * 0.8));
    nodes.forEach(({ id }, index) => {
      positions.set(id, { x: (index % n) * 184, y: Math.floor(index / n) * 120 });
    });
    return positions;
  }
  const adjacent = new Map<string, Set<string>>();
  for (const node of nodes) adjacent.set(node.id, new Set());
  for (const {subject, object} of edges) {
    if (typeof object === "string") continue;
    adjacent.get(subject.id)?.add(object.id);
    adjacent.get(object.id)?.add(subject.id);
  }
  const levels = [[state.seed.id]];
  const seen = new Set([state.seed.id]);
  for (const layer of levels) {
    const next: string[] = [];
    for (const id of layer) {
      for (const neighbour of adjacent.get(id) ?? []) {
        if (!seen.has(neighbour)) next.push(neighbour);
        seen.add(neighbour);
      }
    }
    if (next.length) levels.push(next);
  }
  const others = nodes.map(n => n.id).filter(id => !seen.has(id));
  if (others.length) levels.push(others);
  let radius = 0;
  let left = 0;
  levels.forEach((layer, depth) => {
    if (layout === "layers") {
      const height = Math.ceil(Math.sqrt(layer.length * 1.8));
      const columns = Math.ceil(layer.length / height);
      layer.forEach((id, i) => {
        positions.set(id, { x: left + Math.floor(i / height) * 174,
          y: (i % height - (Math.min(height, layer.length) - 1) / 2) * 122 });
      });
      left += columns * 174 + 96;
      return;
    }
    if (!depth) {
      positions.set(state.seed.id, { x: 0, y: 0 });
      return;
    }
    let from = 0;
    while (from < layer.length) {
      radius += 174;
      const count = Math.min(layer.length - from, Math.floor(radius * 2 * Math.PI / 178));
      for (let i = 0; i < count; i++) {
        const angle = 2 * Math.PI * i / count + (radius % 348 ? 0 : 0.28);
        positions.set(layer[from + i], { x: radius * Math.cos(angle), y: radius * Math.sin(angle) });
      }
      from += count;
    }
  });
  return positions;
}

export const palette = [
  ["#087369", "#e0f6f1", "round-rectangle", "diamond"],
  ["#5951a4", "#eeebff", "round-hexagon", "cube"],
  ["#88510d", "#fff1d2", "round-octagon", "circle"],
  ["#1b629e", "#dcefff", "ellipse", "planes"],
  ["#ae4261", "#ffe4ed", "round-tag", "bars"],
  ["#497028", "#ebf5d6", "cut-rectangle", "panel"],
] as const;

export function styles(nodes: Item[]) {
  const types = [...new Set(nodes.map(typeOf))];
  return new Map(types.map((type, i) => [type, palette[i % palette.length]!]));
}
