import cytoscape, { type Core, type ElementDefinition, type StylesheetJson } from "cytoscape";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { LIMITS, type Fact, type Graph, type Group, type Item, type Reply } from "../contract/explorer";
import type { Layout } from "../contract/session";
import { Controls, Steps } from "./controls";
import { useAnswer, useData } from "./data";
import { inOrder, origin } from "./details";
import { useExplorer, type Selection } from "./explorer";
import { isNarrow, ITEM, remember, settle, type Position } from "./layout";
import { Button, ICONS, SHAPES, type Look, type LookOf } from "./parts";
import { from, number, plural, sentence, shorten } from "./words";
import { contents, planFor, type Contents, type Path, type Plan, type Workspace } from "./workspace";

/** Colours for relationships. Calculated ones are always violet and dashed, and the key says so in words. */
const LINES = {
  Original: [["#4f7480", "#9dbbc6"], ["#b0661a", "#eeb273"], ["#2a78b0", "#86c3ee"], ["#5f7d23", "#b5d57a"], ["#a8456c", "#f0a1bf"]],
  Calculated: [["#6d4fb3", "#bfa9ff"], ["#a0449f", "#eda3ec"], ["#4a5ac4", "#a5b1ff"]],
};

export interface Line { key: string; predicate: Item; kind: Fact["kind"]; colors: string[] }
/** One entry in the key for each relationship on the canvas, in the order they appeared. */
export function legendOf({ facts }: Contents): Map<string, Line> {
  const lines = new Map<string, Line>();
  const used = { Original: 0, Calculated: 0 };
  for (const { predicate, kind } of facts) {
    const key = kind + " " + predicate.id;
    if (!lines.has(key)) lines.set(key, { key, predicate, kind, colors: LINES[kind][used[kind]++ % LINES[kind].length] });
  }
  return lines;
}

const FONT = "system-ui, -apple-system, \"Segoe UI\", sans-serif";
export function sheet(dark: boolean): StylesheetJson {
  const [accent, paper, ink] = dark ? ["#7fe3d3", "#10222b", "#e8f1f4"] : ["#0b6f65", "#ffffff", "#1b2f3a"];
  return [
    { selector: "node", style: {
      "width": ITEM.width, "height": ITEM.height, "shape": "data(shape)" as cytoscape.Css.NodeShape, "shape-polygon-points": "data(points)", "corner-radius": "data(radius)", "background-color": "data(fill)",
      "border-width": 1.5, "border-color": "data(ink)", "label": "data(label)", "color": "data(ink)", "font-family": FONT,
      "font-size": "data(size)", "font-weight": 600, "text-valign": "center", "text-halign": "center", "text-margin-x": 12,
      "text-wrap": "wrap", "text-max-width": "300px", "text-overflow-wrap": "whitespace", "min-zoomed-font-size": 5,
      "background-image": "data(icon)", "background-width": 17, "background-height": 17, "background-position-x": "9px", "background-position-y": "50%",
      "background-image-containment": "over", "overlay-opacity": 0,
      // Always there, and all but invisible until it is needed. A change of width would make
      // Cytoscape work out every link of the item again, which is slow around a hub.
      "outline-width": 3, "outline-offset": 3, "outline-color": accent, "outline-opacity": 0.001,
    } },
    { selector: "node.seed", style: { "border-width": 3.5 } },
    { selector: "node.more", style: {
      "shape": "round-rectangle", "height": 34, "background-opacity": 0, "border-style": "dashed", "border-color": accent, "color": accent,
      "text-margin-x": 0, "font-size": 11.5,
    } },
    // What a record that stands alone could be followed along.
    { selector: "node.way", style: {
      "shape": "round-rectangle", "width": WAY.width, "height": WAY.height, "background-opacity": 0.6, "background-color": paper, "border-style": "dashed", "border-color": accent, "color": accent,
      "text-margin-x": 0,
    } },
    { selector: "edge", style: {
      "width": 1.6, "line-color": "data(color)", "target-arrow-color": "data(color)", "target-arrow-shape": "triangle", "arrow-scale": 0.85,
      "curve-style": "bezier", "control-point-step-size": 34, "overlay-opacity": 0,
    } },
    // Links between the same two items bend apart. One alone is straight, which is much less work.
    { selector: "edge.alone", style: { "curve-style": "straight" } },
    { selector: "edge.calculated", style: { "line-style": "dashed", "line-dash-pattern": [7, 4] } },
    { selector: "edge.more, edge.way", style: { "line-style": "dotted", "line-color": accent, "target-arrow-shape": "none", "opacity": 0.6 } },
    { selector: "edge.branch", style: { "curve-style": "taxi", "taxi-direction": "vertical", "taxi-turn": "100%" } },
    { selector: "node.selected, node.pointed, node.focused", style: { "outline-opacity": 1 } },
    { selector: "node.focused", style: { "outline-color": ink } },
    { selector: "edge.selected, edge.pointed, edge.focused", style: {
      // Above everything, or the records at its ends would cover the label.
      "width": 3.4, "z-compound-depth": "top", "label": "data(label)", "font-family": FONT, "font-size": 12, "font-weight": 600, "color": ink,
      "text-background-color": paper, "text-background-opacity": 0.95, "text-background-padding": "4px", "text-background-shape": "roundrectangle",
      "text-wrap": "wrap", "text-max-width": "88px",
    } },
    { selector: "edge.focused", style: { "line-color": ink, "target-arrow-color": ink } },
    { selector: ".faded", style: { "opacity": 0.12 } },
    { selector: "edge.gone", style: { "display": "none" } },
  ];
}

const icons = new Map<string, string>();
/** Icons come from a fixed set drawn for Procyon. Nothing from the data ever reaches this markup. */
export function iconImage(name: keyof typeof ICONS, color: string): string {
  const key = name + color;
  let image = icons.get(key);
  if (!image) {
    image = "data:image/svg+xml," + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${ICONS[name]}"/></svg>`);
    icons.set(key, image);
  }
  return image;
}

let pen: CanvasRenderingContext2D | null | undefined;
/** How wide a name is in the font of the canvas. Without a browser, about as wide. */
export function widthOf(text: string, size: number): number {
  if (pen === undefined) pen = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
  if (!pen) return text.length * size * 0.56;
  pen.font = `600 ${size}px ${FONT}`;
  return pen.measureText(text).width;
}
/** A name in lines that fit. It breaks between words, or after a hyphen in a word that is too long for a line. `cut` says that even that didn't help. */
function linesOf(text: string, size: number, width: number): { lines: string[]; cut: boolean } {
  const fits = (part: string) => widthOf(part.trimEnd(), size) <= width;
  let cut = false;
  const pieces = (text.match(/\S+\s*/g) ?? []).flatMap(word => fits(word) ? word : word.match(/[^-/_]*[-/_]+\s*|[^-/_]+/g)!).flatMap(piece => {
    const found = [];
    let letters = [...piece];
    while (!fits(letters.join("")) && letters.length > 1) {
      cut = true;
      let end = letters.length - 1;
      while (end > 1 && !fits(letters.slice(0, end).join(""))) end--;
      found.push(letters.slice(0, end).join(""));
      letters = letters.slice(end);
    }
    return [...found, letters.join("")];
  });
  const lines: string[] = [];
  for (const piece of pieces) {
    if (lines.length && fits(lines.at(-1)! + piece)) lines[lines.length - 1] += piece;
    else lines.push(piece);
  }
  return { lines: lines.map(line => line.trimEnd()), cut };
}
/** The same, with no more lines than there is room for. The last one says that something is missing. */
export function clipped(text: string, size: number, width: number, most: number): string {
  const { lines } = linesOf(text, size, width);
  if (lines.length <= most) return lines.join("\n");
  const last = [...lines[most - 1]];
  while (last.length && widthOf(last.join("") + "…", size) > width) last.pop();
  return [...lines.slice(0, most - 1), last.join("").trimEnd() + "…"].join("\n");
}

/** How the canvas draws an item: its icon and its name, on a card in the look of its class. */
export function cardOf({ id, label }: Item, look: Look, dark: boolean) {
  const [ink, fill] = dark ? [look.darkInk, look.darkFill] : [look.ink, look.fill];
  return { ...PLAIN, id: "n:" + id, ...nameOn(label), ink, fill, ...SHAPES[look.shape], icon: iconImage(look.icon, ink) };
}
/** Two lines in the usual size, or three smaller ones. A word is only cut when it is too long for both. */
const nameOn = remember((label: string) => {
  const { lines, cut } = linesOf(label, 11.5, 80);
  return lines.length <= 2 && !cut ? { label: lines.join("\n"), size: 11.5 } : { label: clipped(label, 10, 82, 3), size: 10 };
});
/** For what is no item, and has a look of its own. Every node needs all of these. */
const PLAIN = { size: 11.5, ink: "#000", fill: "#fff", shape: "round-rectangle", points: "-1 -1 1 -1 1 1 -1 1", radius: 8, icon: "none" };

/** One relationship of a record that stands alone: a place on the graph that opens it. */
interface Way { id: string; label: string; from?: string; count: number; plan: Plan; position: Position }
const WAY = { width: 132, height: 52 };
function waysFrom({ seed, positions }: Workspace, groups: Group[], filters: Parameters<typeof planFor>[2]): Way[] {
  const ids = groups.map(({ direction, predicate }) => `w:${direction} ${predicate.id}`);
  const middle = positions.get(seed.id)!, places = settle(new Map([[seed.id, middle]]), seed.id, [seed.id, ...ids], ids.map(id => [seed.id, id]));
  // On a phone they branch off to both sides of a line through the record, because a ring would be too small to read.
  const rows = Math.ceil(ids.length / 2), above = Math.floor(rows / 2);
  const branch = (i: number): Position => {
    const row = Math.floor(i / 2) - above, step = WAY.height + 14;
    return { x: middle.x + (i % 2 ? 1 : -1) * (WAY.width / 2 + 14), y: middle.y + (row < 0 ? row * step - 18 : (row + 1) * step + 18) };
  };
  return groups.map((group, i) => ({
    id: ids[i], label: group.predicate.label, from: origin(group), count: group.count, plan: planFor(seed.id, group, filters),
    position: isNarrow() ? branch(i) : places.get(ids[i])!,
  }));
}

function elements(work: Workspace, lines: Map<string, Line>, lookOf: LookOf, dark: boolean, ways: Way[]): (ElementDefinition & { classes: string[]; position?: Position })[] {
  const { items, facts, more } = contents(work);
  const pair = (one: string, other: string) => one < other ? one + " " + other : other + " " + one;
  const links = new Map<string, number>();
  for (const { subject, object } of facts) {
    const key = pair(subject.id, (object as Item).id);
    links.set(key, (links.get(key) ?? 0) + 1);
  }
  const isAlone = (one: string, other: string) => one !== other && links.get(pair(one, other)) === 1;
  // Copies, because Cytoscape changes the ones it is given, and undo needs the old ones as they were.
  const place = (id: string) => ({ ...work.positions.get(id)! });
  return [
    ...items.map(item => ({ group: "nodes" as const, classes: item.id === work.seed.id ? ["seed"] : [], position: place(item.id), data: cardOf(item, lookOf(item), dark) })),
    ...more.map(({ id, left }) => ({
      group: "nodes" as const, classes: ["more"], position: place(id), data: { ...PLAIN, id: "n:" + id, label: left === undefined ? "Show more" : `+${number(left)} more` },
    })),
    ...facts.map(({ id, subject, predicate, object, kind }) => ({
      group: "edges" as const, classes: [...kind === "Calculated" ? ["calculated"] : [], ...isAlone(subject.id, (object as Item).id) ? ["alone"] : []],
      data: {
        id: "f:" + id, source: "n:" + subject.id, target: "n:" + (object as Item).id,
        label: shorten(predicate.label, 60) + (kind === "Calculated" ? " · Calculated" : ""), color: lines.get(kind + " " + predicate.id)!.colors[dark ? 1 : 0],
      },
    })),
    ...more.map(({ id, expansion }) => ({
      group: "edges" as const, classes: ["more", "alone"], data: { id: "f:" + id, source: "n:" + expansion.plan.id, target: "n:" + id, color: "#000" },
    })),
    ...ways.map(({ id, label, from, count, position }) => ({
      group: "nodes" as const, classes: ["way"], position: { ...position }, data: { ...PLAIN, id, label: `${clipped(label, 11.5, 116, from ? 1 : 2)}\n${from ? clipped(from, 11.5, 116, 1) + "\n" : ""}+${number(count)}` },
    })),
    ...ways.map(({ id }) => ({ group: "edges" as const, classes: ["way", isNarrow() ? "branch" : "alone"], data: { id: "e" + id, source: "n:" + work.seed.id, target: id, color: "#000" } })),
  ];
}

/** Changes only what is different, so a large canvas stays quick and nothing jumps. */
function draw(cy: Core, next: ReturnType<typeof elements>, animate: boolean) {
  const wanted = new Set(next.map(({ data }) => data.id));
  cy.batch(() => {
    cy.elements().filter(element => !wanted.has(element.id())).remove();
    cy.add(next.filter(({ data }) => cy.getElementById(data.id!).empty()));
    for (const { data, classes, position } of next) {
      const element = cy.getElementById(data.id!);
      element.data(data);
      for (const name of ["seed", "more", "calculated", "alone", "way", "branch"]) element.toggleClass(name, classes.includes(name));
      if (!position || !element.isNode()) continue;
      const at = element.position();
      if (at.x === position.x && at.y === position.y) continue;
      if (animate) element.animate({ position, duration: 220 });
      else element.position(position);
    }
  });
}

const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Smaller than this, the names on a path can't be read. */
const READABLE = 0.8;

/** Shows everything, or only a path. One that is too long to read as a whole is shown from its start on. */
export function fitGraph(cy: Core, animate = !calm(), path?: Path) {
  const links = path?.facts.reduce((all, { id }) => all.union(cy.getElementById("f:" + id)), cy.collection());
  const { w, h, x1, y1 } = (links?.union(links.connectedNodes()) ?? cy.elements()).boundingBox({ includeOverlays: false });
  if (!w || !cy.width()) return;
  // A path keeps clear of the buttons in the corners. A phone needs every pixel.
  const edge = isNarrow() ? 12 : 34, [left, top, rest] = path ? [60, 58, 18] : [edge, edge, edge];
  const [width, height] = [cy.width() - left - rest, cy.height() - top - rest];
  const zoom = Math.max(Math.min(width / w, height / h, 1.12), path ? READABLE : 0);
  const start = path && cy.getElementById("n:" + path.input.from).position();
  const place = (space: number, size: number, low: number, from: number) => size * zoom <= space ? (space - size * zoom) / 2 - low * zoom
    : from < low + size / 2 ? -low * zoom : space - (low + size) * zoom;
  const pan = { x: left + place(width, w, x1, start?.x ?? 0), y: top + place(height, h, y1, start?.y ?? 0) };
  cy.stop();
  if (animate) cy.animate({ zoom, pan, duration: 220 });
  else cy.viewport({ zoom, pan });
}

function describeAt(id: string | undefined, { items, facts, more }: Contents, graphs: Graph[], ways: Way[] = []): { selection?: Selection; text: string } | undefined {
  if (!id) return undefined;
  const way = ways.find(one => id.endsWith(one.id));
  if (way) return { text: `${way.label}${way.from ? `, ${way.from}` : ""} · ${plural(way.count, "record")}. Select to add ${way.count > LIMITS.page ? `the first ${LIMITS.page}` : way.count === 1 ? "it" : "them"}.` };
  const name = id.slice(2);
  const item = id.startsWith("n:") && items.find(one => one.id === name);
  if (item) {
    const count = facts.filter(({ subject, object }) => subject.id === name || (object as Item).id === name).length;
    return { selection: { kind: "item", item }, text: `${item.label} · ${item.typeLabel} · ${plural(count, "link")} here · ${from(graphs, item.graph)}` };
  }
  const fact = id.startsWith("f:") && facts.find(one => one.id === name);
  if (fact) return { selection: { kind: "fact", fact }, text: `${fact.kind} · ${sentence(fact)} · ${from(graphs, fact.graph)}` };
  const rest = more.find(one => one.id === name);
  if (!rest) return undefined;
  const { shown, total } = rest.expansion;
  return { text: `Showing ${number(shown)}${total === undefined ? "" : ` of ${number(total)}`}. Select to add the next ones.` };
}

/** Everything on the canvas that belongs to what is selected. A path is selected as a whole. */
function idsOf(selection?: Selection): string[] {
  if (!selection) return [];
  if (selection.kind === "item") return ["n:" + selection.item.id];
  if (selection.kind !== "path") return ["f:" + selection.fact.id];
  const { input, facts } = selection.path;
  return ["n:" + input.from, "n:" + input.to, ...facts.map(fact => "f:" + fact.id)];
}

const NONE: Reply<"relationshipCounts">[] = [];
export function Canvas({ dark, off }: { dark: boolean; off: ReadonlySet<string> }) {
  const explorer = useExplorer();
  const { graphs, lookOf } = useData();
  const work = explorer.work!;
  const drawn = contents(work);
  const lines = useMemo(() => legendOf(drawn), [drawn]);
  const [pointed, setPointed] = useState<string>();
  const [focused, setFocused] = useState<string>();
  /** The record that arrow keys move, and whether they already have. */
  const [moving, setMoving] = useState<{ id: string; begun: boolean }>();
  const box = useRef<HTMLDivElement>(null);
  const graph = useRef<Core | undefined>(undefined);
  /** Whether someone has moved or zoomed the view. Until then it always shows everything. */
  const moved = useRef(false);
  const chosen = useMemo(() => idsOf(explorer.selection), [explorer.selection]);
  const path = explorer.selection?.kind === "path" ? explorer.selection.path : undefined;
  const [selected] = chosen;
  // A record alone would be a picture of nothing, so the ways on from it are there too.
  const alone = drawn.items.length === 1 && !drawn.facts.length && !drawn.more.length;
  const counts = useAnswer("relationshipCounts", alone ? { id: work.seed.id, ...explorer.filters, limit: 100 } : undefined);
  const pages = counts.last ? counts.all : NONE;
  const ways = useMemo(() => alone ? waysFrom(work, inOrder(pages.flatMap(page => page.data?.groups ?? [])), explorer.filters) : [], [alone, work, pages, explorer.filters]);

  // Cytoscape calls back long after a render, so it always looks up the latest one here.
  const latest = useRef({ explorer, drawn, path, ways, selected });
  latest.current = { explorer, drawn, path, ways, selected };
  const activate = (id: string | undefined) => {
    const { explorer, drawn, ways } = latest.current;
    const way = ways.find(one => id?.endsWith(one.id));
    if (way) return void explorer.expand(way.plan);
    const rest = drawn.more.find(one => "n:" + one.id === id || "f:" + one.id === id);
    if (rest) return void explorer.expand(rest.expansion.plan);
    const target = describeAt(id, drawn, [])?.selection;
    if (target) explorer.show(target);
  };

  useEffect(() => {
    const cy = graph.current = cytoscape({
      container: box.current, elements: [], layout: { name: "preset" }, minZoom: 0.04, maxZoom: 2.5, boxSelectionEnabled: false, autounselectify: true,
    });
    cy.on("tap", event => {
      setFocused(undefined);
      setMoving(undefined);
      if (event.target === cy) latest.current.explorer.close();
      else activate(event.target.id());
    });
    cy.on("dragpan scrollzoom pinchzoom", () => { moved.current = true; });
    cy.on("mouseover", "node, edge", event => setPointed(event.target.id()));
    cy.on("mouseout", "node, edge", () => setPointed(undefined));
    cy.on("dragfree", "node", event => { if (!event.target.hasClass("way")) latest.current.explorer.move(event.target.id().slice(2), { ...event.target.position() }); });
    let corner: { left: number; top: number } | undefined;
    const watch = new ResizeObserver(() => {
      cy.resize();
      if (!cy.width()) return;
      // When a panel opens or closes, nothing on the screen moves for whoever has chosen a view.
      const { left, top } = box.current!.getBoundingClientRect();
      if (!moved.current) fitGraph(cy, false, latest.current.path);
      else if (corner) { cy.panBy({ x: corner.left - left, y: corner.top - top }); reveal(cy, latest.current.selected); }
      corner = { left, top };
    });
    watch.observe(box.current!);
    return () => { watch.disconnect(); cy.destroy(); graph.current = undefined; };
  }, []);

  const shape = useRef(""), shown = useRef(path);
  useEffect(() => {
    const cy = graph.current!;
    cy.style(sheet(dark));
    const first = cy.elements().empty();
    draw(cy, elements(work, lines, lookOf, dark, ways), !first && !calm());
    // Look again at the whole when its extent changed, but not when someone only moved an item.
    const extent = [work.seed.id, work.layout, drawn.items.length, drawn.more.length, ways.length].join();
    const newPath = path && path !== shown.current;
    shown.current = path;
    if (extent !== shape.current || newPath) {
      shape.current = extent;
      setFocused(undefined);
      // Fit to where things are going, not to where they are while they move.
      const timer = setTimeout(() => { moved.current = false; fitGraph(cy, !first && !calm(), path); }, first || calm() ? 0 : 240);
      return () => clearTimeout(timer);
    }
  }, [work, drawn, lines, lookOf, dark, path, ways]);

  // What someone selects in a list or in the details is in view here too.
  useEffect(() => { if (reveal(graph.current!, selected)) moved.current = true; }, [selected]);

  // Pointing and moving happen many times a second, so each touches only what it marks.
  useMark(graph, "selected", chosen, drawn);
  useMark(graph, "pointed", pointed, drawn);
  useMark(graph, "focused", focused, drawn);
  useEffect(() => {
    const cy = graph.current!;
    cy.batch(() => {
      const faded = new Set(drawn.items.filter(item => off.has("class " + (item.type ?? item.category))).map(({ id }) => id));
      for (const item of drawn.items) cy.getElementById("n:" + item.id).toggleClass("faded", faded.has(item.id));
      for (const { id, kind, predicate, subject, object } of drawn.facts) {
        cy.getElementById("f:" + id).toggleClass("gone", off.has(kind + " " + predicate.id)).toggleClass("faded", faded.has(subject.id) || faded.has((object as Item).id));
      }
    });
  }, [off, drawn]);

  const fit = () => { moved.current = false; fitGraph(graph.current!); };
  const zoom = (factor: number) => {
    const cy = graph.current!;
    moved.current = true;
    cy.zoom({ level: cy.zoom() * factor, renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 } });
  };
  const pan = (x: number, y: number) => { moved.current = true; graph.current!.panBy({ x, y }); };
  const nudge = (id: string, [dx, dy]: number[]) => {
    const at = work.positions.get(id.slice(2));
    if (!at) return;
    explorer.move(id.slice(2), { x: at.x + dx * 24, y: at.y + dy * 24 }, moving?.id === id && moving.begun);
    setMoving({ id, begun: true });
  };
  const focus = (id: string) => {
    setFocused(id);
    if (reveal(graph.current!, id)) moved.current = true;
  };

  function onKeyDown(event: KeyboardEvent) {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const cy = graph.current!;
    const current = focused ?? selected;
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (event.key === "m" && current?.startsWith("n:")) {
      if (!moving) focus(current);
      setMoving(moving ? undefined : { id: current, begun: false });
    } else if (step && moving) nudge(moving.id, step);
    else if (step && event.shiftKey) {
      // Walk round the links of the current item.
      const origin = current?.startsWith("f:") ? cy.getElementById(current).source() : cy.getElementById(current ?? "");
      const links = origin.nonempty() ? origin.connectedEdges(":visible").map(edge => edge.id()) : [];
      const next = links[(links.indexOf(current ?? "") + (step[0] + step[1]) + links.length + (links.includes(current ?? "") ? 0 : +(step[0] + step[1] < 0))) % links.length];
      if (next) focus(next);
    } else if (step) {
      const here = cy.getElementById(current ?? "");
      const start = current?.startsWith("f:") ? here.source() : here;
      const next = start.nonempty() ? toward(cy, start.position(), step) : "n:" + work.seed.id;
      if (next) focus(next);
    } else if (event.key === "Enter" || event.key === " ") activate(current ?? "n:" + work.seed.id);
    else if (event.key === "+" || event.key === "=") zoom(1.25);
    else if (event.key === "-") zoom(0.8);
    else if (event.key === "0" || event.key === "Home") fit();
    else if (event.key === "Escape" && !focused) explorer.close();
    else if (event.key === "Escape") { setFocused(undefined); setMoving(undefined); }
    else return;
    event.preventDefault();
  }

  const spoken = moving && focused ? "Arrow keys now move this record. Press M again to stop." : describeAt(focused, drawn, graphs, ways)?.text;
  const hint = !alone ? undefined : ways.length ? "Choose what to follow. Nothing is loaded until you do." : counts.last?.data && "No links are recorded for this record in the data you can see.";
  const line = describeAt(pointed ?? focused, drawn, graphs, ways)?.text ?? hint;
  const { items, facts } = drawn;

  return <div className="canvas">
    <div ref={box} className="drawing __________cytoscape_container" tabIndex={0} role="application" aria-roledescription="graph" onKeyDown={onKeyDown}
      aria-label={`Graph of ${plural(items.length, "record")} and ${plural(facts.length, "link")}`} aria-describedby="canvas-help" onBlur={() => { setFocused(undefined); setMoving(undefined); }}/>
    <Controls helpId="canvas-help" what="the view" zoom={closer => zoom(closer ? 1.25 : 0.8)} fit={fit} pan={pan}
      help="Arrow keys move between records. With Shift, they move between the links of a record. Enter shows the details, and Escape closes them. M starts and stops moving a record with the arrow keys. Plus and minus zoom, and 0 shows everything. The table holds the same records and links.">
      {selected?.startsWith("n:") && work.positions.has(selected.slice(2)) && <Steps title="Move the selected record" go={step => nudge(selected, step)}/>}
    </Controls>
    <div className="canvas-layout"><select aria-label="Arrange" value={work.layout} onChange={event => explorer.relayout(event.target.value as Layout)}>
      <option value="radial">Around the start</option><option value="layers">In columns</option><option value="grid">In a grid</option></select>
      <Button label="Tidy" title="Arrange everything again" onClick={() => explorer.relayout(work.layout)}/></div>
    {line && <p className="readout">{line}</p>}
    <p className="unseen" aria-live="polite">{spoken}</p>
  </div>;
}

/** Moves the view as far as it takes to see an item, and says whether it had to. */
function reveal(cy: Core, id?: string): boolean {
  const element = cy.getElementById(id ?? "");
  if (element.empty() || !cy.width()) return false;
  const { x1, x2, y1, y2 } = element.renderedBoundingBox(), edge = 4;
  const missing = (low: number, high: number, size: number) => low < edge ? edge - low : Math.min(size - edge - high, 0);
  const [x, y] = [missing(x1, x2, cy.width()), missing(y1, y2, cy.height())];
  if (x || y) cy.panBy({ x, y });
  return !!(x || y);
}

/** Keeps one mark on the elements it belongs to, and takes it off again. A link brings the records at its ends with it. */
function useMark(graph: { current: Core | undefined }, name: string, marked: string | string[] | undefined, drawn: Contents) {
  useEffect(() => {
    const cy = graph.current!;
    let elements = cy.collection();
    for (const id of [marked ?? []].flat()) {
      const element = cy.getElementById(id);
      elements = elements.union(element).union(element.connectedNodes());
    }
    elements.addClass(name);
    return () => { elements.removeClass(name); };
  }, [graph, name, marked, drawn]);
}

/** The closest item in the direction of an arrow key. */
function toward(cy: Core, { x, y }: Position, [dx, dy]: number[]): string | undefined {
  let best: { id: string; cost: number } | undefined;
  cy.nodes().forEach(node => {
    const at = node.position();
    const [along, aside] = [(at.x - x) * dx + (at.y - y) * dy, Math.abs((at.x - x) * dy) + Math.abs((at.y - y) * dx)];
    if (along <= 1) return;
    const cost = along + aside * 2;
    if (!best || cost < best.cost) best = { id: node.id(), cost };
  });
  return best?.id;
}

