import cytoscape, { type Core, type ElementDefinition, type StylesheetJson } from "cytoscape";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { Fact, Graph, Item } from "../contract/explorer";
import type { Layout } from "../contract/session";
import { useData } from "./data";
import { useExplorer, type Selection } from "./explorer";
import { ITEM, type Position } from "./layout";
import { Button, ICONS, Icon, type LookOf } from "./parts";
import { from, number, plural, sentence, shorten } from "./words";
import { contents, type Contents, type Path, type Workspace } from "./workspace";

/** Colours for relationships. Calculated ones are always violet and dashed, and the key says so in words. */
const LINES = {
  Original: [["#4f7480", "#9dbbc6"], ["#b0661a", "#eeb273"], ["#2a78b0", "#86c3ee"], ["#5f7d23", "#b5d57a"], ["#a8456c", "#f0a1bf"]],
  Calculated: [["#6d4fb3", "#bfa9ff"], ["#a0449f", "#eda3ec"], ["#4a5ac4", "#a5b1ff"]],
};

export interface Line { key: string; predicate: Item; kind: Fact["kind"]; colors: string[] }
/** One entry in the key for each relationship on the canvas, in the order they appeared. */
export function linesOf({ facts }: Contents): Map<string, Line> {
  const lines = new Map<string, Line>();
  const used = { Original: 0, Calculated: 0 };
  for (const { predicate, kind } of facts) {
    const key = kind + " " + predicate.id;
    if (!lines.has(key)) lines.set(key, { key, predicate, kind, colors: LINES[kind][used[kind]++ % LINES[kind].length] });
  }
  return lines;
}

export function sheet(dark: boolean): StylesheetJson {
  const [accent, paper, ink] = dark ? ["#7fe3d3", "#10222b", "#e8f1f4"] : ["#0b6f65", "#ffffff", "#1b2f3a"];
  const font = "system-ui, -apple-system, \"Segoe UI\", sans-serif";
  return [
    { selector: "node", style: {
      "width": ITEM.width, "height": ITEM.height, "shape": "data(shape)" as cytoscape.Css.NodeShape, "background-color": "data(fill)",
      "border-width": 1.5, "border-color": "data(ink)", "label": "data(label)", "color": "data(ink)", "font-family": font,
      "font-size": "data(size)", "font-weight": 600, "text-valign": "center", "text-halign": "center", "text-margin-y": 10,
      "text-wrap": "wrap", "text-max-width": "82px", "text-overflow-wrap": "whitespace", "min-zoomed-font-size": 5,
      "background-image": "data(icon)", "background-width": 17, "background-height": 17, "background-position-x": "50%", "background-position-y": "7px",
      "background-image-containment": "over", "overlay-opacity": 0,
      // Always there, and all but invisible until it is needed. A change of width would make
      // Cytoscape work out every link of the item again, which is slow around a hub.
      "outline-width": 3, "outline-offset": 3, "outline-color": accent, "outline-opacity": 0.001,
    } },
    { selector: "node.seed", style: { "border-width": 3.5 } },
    { selector: "node.more", style: {
      "shape": "round-rectangle", "height": 34, "background-opacity": 0, "border-style": "dashed", "border-color": accent, "color": accent,
      "text-margin-y": 0, "font-size": 11.5,
    } },
    { selector: "edge", style: {
      "width": 1.6, "line-color": "data(color)", "target-arrow-color": "data(color)", "target-arrow-shape": "triangle", "arrow-scale": 0.85,
      "curve-style": "bezier", "control-point-step-size": 34, "overlay-opacity": 0,
    } },
    // Links between the same two items bend apart. One alone is straight, which is much less work.
    { selector: "edge.alone", style: { "curve-style": "straight" } },
    { selector: "edge.calculated", style: { "line-style": "dashed", "line-dash-pattern": [7, 4] } },
    { selector: "edge.more", style: { "line-style": "dotted", "line-color": accent, "target-arrow-shape": "none", "opacity": 0.6 } },
    { selector: "node.selected, node.pointed, node.focused", style: { "outline-opacity": 1 } },
    { selector: "node.focused", style: { "outline-color": ink } },
    { selector: "edge.selected, edge.pointed, edge.focused", style: {
      // Above everything, or the records at its ends would cover the label.
      "width": 3.4, "z-compound-depth": "top", "label": "data(label)", "font-family": font, "font-size": 12, "font-weight": 600, "color": ink,
      "text-background-color": paper, "text-background-opacity": 0.95, "text-background-padding": "4px", "text-background-shape": "roundrectangle",
      "text-wrap": "wrap", "text-max-width": "88px",
    } },
    { selector: "edge.focused", style: { "line-color": ink, "target-arrow-color": ink } },
    { selector: "node.faded", style: { "opacity": 0.12 } },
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

/** Lets a word that is wider than an item break, without breaking ordinary words. */
export const breakable = (text: string) => text.replace(/[-/_](?=\S)/g, "$&\u200b")
  .replace(/[^\s\u200b]{14,}/g, word => word.replace(/(.{12})(?=.)/g, "$1\u200b"));

function elements(work: Workspace, lines: Map<string, Line>, lookOf: LookOf, dark: boolean): (ElementDefinition & { classes: string[]; position?: Position })[] {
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
    ...items.map(item => {
      const look = lookOf(item);
      const [ink, fill] = dark ? [look.darkInk, look.darkFill] : [look.ink, look.fill];
      return {
        group: "nodes" as const, classes: item.id === work.seed.id ? ["seed"] : [], position: place(item.id),
        data: { id: "n:" + item.id, label: breakable(shorten(item.label, 36)), size: item.label.length > 24 ? 10 : 11.5, ink, fill, shape: look.shape, icon: iconImage(look.icon, ink) },
      };
    }),
    ...more.map(({ id, left }) => ({
      group: "nodes" as const, classes: ["more"], position: place(id),
      data: { id: "n:" + id, label: left === undefined ? "Show more" : `+${number(left)} more`, size: 11.5, ink: "#000", fill: "#fff", shape: "round-rectangle", icon: "none" },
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
      for (const name of ["seed", "more", "calculated", "alone"]) element.toggleClass(name, classes.includes(name));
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
  // A path keeps clear of the buttons in the corners.
  const [left, top, rest] = path ? [60, 58, 18] : [34, 34, 34];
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

function describeAt(id: string | undefined, { items, facts, more }: Contents, graphs: Graph[]): { selection?: Selection; text: string } | undefined {
  if (!id) return undefined;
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

export function Canvas({ dark }: { dark: boolean }) {
  const explorer = useExplorer();
  const { graphs, lookOf } = useData();
  const work = explorer.work!;
  const drawn = contents(work);
  const lines = useMemo(() => linesOf(drawn), [drawn]);
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const [pointed, setPointed] = useState<string>();
  const [focused, setFocused] = useState<string>();
  const [help, setHelp] = useState(false);
  /** The record that arrow keys move, and whether they already have. */
  const [moving, setMoving] = useState<{ id: string; begun: boolean }>();
  const box = useRef<HTMLDivElement>(null);
  const graph = useRef<Core | undefined>(undefined);
  const chosen = useMemo(() => idsOf(explorer.selection), [explorer.selection]);
  const path = explorer.selection?.kind === "path" ? explorer.selection.path : undefined;
  const [selected] = chosen;

  // Cytoscape calls back long after a render, so it always looks up the latest one here.
  const latest = useRef({ explorer, drawn, path });
  latest.current = { explorer, drawn, path };
  const activate = (id: string | undefined) => {
    const { explorer, drawn } = latest.current;
    const rest = drawn.more.find(one => "n:" + one.id === id || "f:" + one.id === id);
    if (rest) return void explorer.expand(rest.expansion.plan);
    const target = describeAt(id, drawn, [])?.selection;
    if (target) explorer.show(target);
  };

  useEffect(() => {
    const cy = graph.current = cytoscape({
      container: box.current, elements: [], layout: { name: "preset" }, minZoom: 0.04, maxZoom: 2.5, boxSelectionEnabled: false, autounselectify: true,
    });
    cy.on("tap", "node, edge", event => { setFocused(undefined); setMoving(undefined); activate(event.target.id()); });
    cy.on("mouseover", "node, edge", event => setPointed(event.target.id()));
    cy.on("mouseout", "node, edge", () => setPointed(undefined));
    cy.on("dragfree", "node", event => latest.current.explorer.move(event.target.id().slice(2), { ...event.target.position() }));
    const watch = new ResizeObserver(() => { cy.resize(); fitGraph(cy, false, latest.current.path); });
    watch.observe(box.current!);
    return () => { watch.disconnect(); cy.destroy(); graph.current = undefined; };
  }, []);

  const shape = useRef(""), shown = useRef(path);
  useEffect(() => {
    const cy = graph.current!;
    cy.style(sheet(dark));
    const first = cy.elements().empty();
    draw(cy, elements(work, lines, lookOf, dark), !first && !calm());
    // Look again at the whole when its extent changed, but not when someone only moved an item.
    const extent = [work.seed.id, work.layout, drawn.items.length, drawn.more.length].join();
    const newPath = path && path !== shown.current;
    shown.current = path;
    if (extent !== shape.current || newPath) {
      shape.current = extent;
      setFocused(undefined);
      // Fit to where things are going, not to where they are while they move.
      const timer = setTimeout(() => fitGraph(cy, !first && !calm(), path), first || calm() ? 0 : 240);
      return () => clearTimeout(timer);
    }
  }, [work, drawn, lines, lookOf, dark, path]);

  // Pointing and moving happen many times a second, so each touches only what it marks.
  useMark(graph, "selected", chosen, drawn);
  useMark(graph, "pointed", pointed, drawn);
  useMark(graph, "focused", focused, drawn);
  useEffect(() => {
    const cy = graph.current!;
    cy.batch(() => {
      for (const item of drawn.items) cy.getElementById("n:" + item.id).toggleClass("faded", off.has("class " + (item.type ?? item.category)));
      for (const fact of drawn.facts) cy.getElementById("f:" + fact.id).toggleClass("gone", off.has(fact.kind + " " + fact.predicate.id));
    });
  }, [off, drawn]);

  const zoom = (factor: number) => {
    const cy = graph.current!;
    cy.zoom({ level: cy.zoom() * factor, renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 } });
  };
  const pan = (x: number, y: number) => graph.current!.panBy({ x, y });
  const nudge = (id: string, [dx, dy]: number[]) => {
    const at = work.positions.get(id.slice(2));
    if (!at) return;
    explorer.move(id.slice(2), { x: at.x + dx * 24, y: at.y + dy * 24 }, moving?.id === id && moving.begun);
    setMoving({ id, begun: true });
  };
  const focus = (id: string) => {
    const cy = graph.current!;
    setFocused(id);
    const element = cy.getElementById(id);
    const { x1, x2, y1, y2 } = element.renderedBoundingBox();
    if (x1 < 20 || y1 < 20 || x2 > cy.width() - 20 || y2 > cy.height() - 20) cy.center(element);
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
    else if (event.key === "0" || event.key === "Home") fitGraph(cy);
    else if (event.key === "Escape") { setFocused(undefined); setMoving(undefined); }
    else return;
    event.preventDefault();
  }

  const spoken = moving && focused ? "Arrow keys now move this record. Press M again to stop." : describeAt(focused, drawn, graphs)?.text;
  const line = describeAt(pointed ?? focused ?? selected, drawn, graphs)?.text;
  const { items, facts } = drawn;
  const classes = useMemo(() => [...new Map(items.map(item => [item.type ?? item.category, item])).values()], [items]);
  const toggle = (key: string) => setOff(old => {
    const next = new Set(old);
    if (!next.delete(key)) next.add(key);
    return next;
  });

  return <div className="canvas">
    <div ref={box} className="drawing __________cytoscape_container" tabIndex={0} role="application" aria-roledescription="graph" onKeyDown={onKeyDown}
      aria-label={`Graph of ${plural(items.length, "record")} and ${plural(facts.length, "link")}`} aria-describedby="canvas-help" onBlur={() => { setFocused(undefined); setMoving(undefined); }}/>
    <div className="canvas-tools" role="group" aria-label="View">
      <Button icon="add" label="Zoom in" hideLabel kind="quiet" onClick={() => zoom(1.25)}/>
      <Button icon="remove" label="Zoom out" hideLabel kind="quiet" onClick={() => zoom(0.8)}/>
      <Button icon="fit" label="Show everything" hideLabel kind="quiet" onClick={() => fitGraph(graph.current!)}/>
      <Button icon="keyboard" label="Moving around" hideLabel kind="quiet" pressed={help} onClick={() => setHelp(!help)}/>
    </div>
    <div className="canvas-layout"><select aria-label="Arrange" value={work.layout} onChange={event => explorer.relayout(event.target.value as Layout)}>
      <option value="radial">Around the start</option><option value="layers">In columns</option><option value="grid">In a grid</option></select>
      <Button label="Tidy" title="Arrange everything again" onClick={() => explorer.relayout(work.layout)}/></div>
    <div className={help ? "canvas-help" : "unseen"} id="canvas-help">
      <p>Arrow keys move between records. With Shift, they move between the links of a record. Enter shows the details. M starts and stops moving a record with the arrow keys. Plus and minus zoom, and 0 shows everything. The table holds the same records and links.</p>
      {help && <Steps title="Move the view" go={([x, y]) => pan(-80 * x, -80 * y)}/>}
      {help && selected?.startsWith("n:") && work.positions.has(selected.slice(2)) && <Steps title="Move the selected record" go={step => nudge(selected, step)}/>}
    </div>
    <div className="key" role="group" aria-label="Key. Select an entry to fade it on the graph.">
      {classes.map(item => {
        const look = lookOf(item), key = "class " + (item.type ?? item.category);
        return <button key={key} type="button" aria-pressed={!off.has(key)} onClick={() => toggle(key)}>
          <span className="key-mark" style={{ color: dark ? look.darkInk : look.ink }}><Icon name={look.icon} size={15}/></span>{item.typeLabel}</button>;
      })}
      {[...lines.values()].map(({ key, predicate, kind, colors }) => <button key={key} type="button" aria-pressed={!off.has(key)} onClick={() => toggle(key)}>
        <span className={`key-line ${kind.toLowerCase()}`} style={{ borderColor: colors[dark ? 1 : 0] }}/>{predicate.label} · {kind}</button>)}
    </div>
    <p className="detail-line"><span>{line ?? "Point at a record or link to read it here."}</span><small>{plural(items.length, "record")}, {plural(facts.length, "link")}</small></p>
    <p className="unseen" aria-live="polite">{spoken}</p>
  </div>;
}

/** Four buttons that do what dragging does, for people who can't drag. */
export function Steps({ title, go }: { title: string; go: (step: number[]) => void }) {
  return <div className="steps" role="group" aria-label={title}><span>{title}</span>
    <Button label="Left" onClick={() => go([-1, 0])}/><Button label="Right" onClick={() => go([1, 0])}/><Button label="Up" onClick={() => go([0, -1])}/><Button label="Down" onClick={() => go([0, 1])}/></div>;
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

