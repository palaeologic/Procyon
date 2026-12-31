import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { Item } from "../contract/explorer";
import { cardOf, clipped, widthOf } from "./canvas";
import { Controls } from "./controls";
import { useData } from "./data";
import { draw, toward, type Part } from "./drawing";
import type { Drawing, Line, Point, Size } from "./layers";
import { ITEM } from "./layout";
import { marksOf, type Ontology, type Tie } from "./ontology";
import { Icon, type Look } from "./parts";
import { filled, revealed, useGestures, whole, zoomed, type Room, type View } from "./sheet";
import { plural } from "./words";

/** The name of a link. Its place is large enough to be hit with a finger. */
const NAME = { size: 11, width: 92, line: 13, most: 4, room: { x: 10, y: 11 } };
/** Room for the controls in the corner, and a little on every other side. On a narrow canvas the controls are above everything. */
const EDGE = { wide: { left: 66, top: 18, other: 18 }, narrow: { left: 10, top: 62, other: 10 } };

/** Which classes to draw, and what ties them to each other. */
interface Content { ids: ReadonlySet<string>; ties: Tie[] }
interface Picture { parts: Part[]; ties: (Tie & Line & { text: string })[] }
function pictureOf(ontology: Ontology, { ids, ties }: Content): Picture {
  const parts = ontology.sections.map(({ title, classes }): Part => ({ title, boxes: classes.flatMap(({ item }) => ids.has(item.id) ? item.id : []) })).filter(({ boxes }) => boxes.length);
  return { parts, ties: ties.map(tie => {
    if (!tie.link) return { ...tie, text: "" };
    const text = clipped(tie.link.label, NAME.size, NAME.width, NAME.most), lines = text.split("\n"), width = Math.max(...lines.map(line => widthOf(line, NAME.size)));
    return { ...tie, text, name: { width: Math.ceil(width) + NAME.room.x, height: lines.length * NAME.line + NAME.room.y } };
  }) };
}

/** The classes and the links between them on an endless canvas. The list beside it holds the same, and more. */
export function Diagram({ ontology, content, selected, dark, choose, close }: { ontology: Ontology; content: Content; selected?: string; dark: boolean; choose: (item: Item) => void; close: () => void }) {
  const { lookOf } = useData();
  const box = useRef<HTMLDivElement>(null), sheet = useRef<HTMLDivElement>(null), helpId = useId();
  const picture = useMemo(() => pictureOf(ontology, content), [ontology, content]);
  const [drawn, setDrawn] = useState<{ picture: Picture; drawing: Drawing }>();
  const [visible, setVisible] = useState(false);
  const [pointed, setPointed] = useState<string>();
  const [focused, setFocused] = useState<string>();
  const ties = useMemo(() => new Map(drawn?.picture.ties.map(tie => [tie.id, tie])), [drawn]);
  const marks = useMemo(() => marksOf(ontology, [...ties.values()], selected), [ontology, ties, selected]);
  const spotOf = (id = "") => drawn?.drawing.boxes.get(id) ?? drawn?.drawing.lines.get(id)?.name;

  // Where the sheet is and how large. It changes many times a second, so React doesn't hear of it.
  const view = useRef<View>({ x: 0, y: 0, zoom: 1 }), untouched = useRef(true);
  const look = (next: View, smooth = false) => {
    view.current = next;
    sheet.current!.dataset.smooth = String(smooth);
    sheet.current!.style.transform = `translate(${next.x}px, ${next.y}px) scale(${next.zoom})`;
  };
  const measure = (): { window: Size; room: Room } => {
    const { clientWidth: width, clientHeight: height } = box.current!, { left, top, other } = width > 600 ? EDGE.wide : EDGE.narrow;
    return { window: { width, height }, room: { left, top, width: width - left - other, height: height - top - other } };
  };
  const fit = (smooth = true) => {
    const { window, room } = measure();
    if (!drawn || !window.width) return;
    untouched.current = true;
    look(whole(drawn.drawing, room, window), smooth);
  };
  const move = (dx: number, dy: number) => { untouched.current = false; look({ ...view.current, x: view.current.x + dx, y: view.current.y + dy }); };
  const zoom = (factor: number, at?: Point) => {
    const { width, height } = measure().window;
    untouched.current = false;
    look(zoomed(view.current, factor, at ?? { x: width / 2, y: height / 2 }), !at);
  };
  const reveal = (ids: Iterable<string>, smooth: boolean) => {
    const { window, room } = measure(), spots = [...ids].flatMap(id => spotOf(id) ?? []);
    if (!drawn || !window.width || !spots.length) return;
    const next = revealed(view.current, spots, ITEM, room, untouched.current);
    look(untouched.current ? filled(next, drawn.drawing, room) : next, smooth);
  };
  /** After something was selected or closed, or the window has another size. Whoever has zoomed or moved keeps their view. */
  const settle = (smooth: boolean) => { if (marks) reveal([...marks.chosen, ...marks.ids], smooth); else if (untouched.current) fit(smooth); };
  const latest = useRef({ fit, settle });
  latest.current = { fit, settle };
  const gestures = useGestures(box, move, zoom);

  useEffect(() => {
    let wasSeen = false, corner: { left: number; top: number } | undefined;
    const watch = new ResizeObserver(([{ contentRect: { width } }]) => {
      setVisible(width > 0);
      if (width) {
        // When the list beside it is folded away, nothing on the screen moves for whoever has chosen a view.
        const { left, top } = box.current!.getBoundingClientRect(), { x, y, zoom } = view.current;
        if (corner && !untouched.current) look({ zoom, x: x + corner.left - left, y: y + corner.top - top });
        corner = { left, top };
        // What was hidden for a moment starts from the whole again.
        if (!wasSeen && untouched.current) latest.current.fit(false);
        latest.current.settle(false);
      }
      wasSeen = width > 0;
    });
    watch.observe(box.current!);
    return () => watch.disconnect();
  }, []);
  // The shape of the window decides about the places, so it has to be there first. After that nothing moves any more.
  useLayoutEffect(() => {
    const { window, room: { width, height } } = measure();
    if (!window.width || drawn?.picture === picture) return;
    // On a phone, the details may take most of the height just now.
    const room = { width, height: window.width > 600 ? height : Math.max(height, width) };
    setDrawn({ picture, drawing: draw(picture.parts, new Map(picture.parts.flatMap(({ boxes }) => boxes.map(id => [id, ITEM]))), picture.ties, room) });
  }, [drawn, picture, visible]);
  useLayoutEffect(() => { latest.current.fit(false); latest.current.settle(false); setFocused(undefined); }, [drawn]);
  useEffect(() => { latest.current.settle(true); }, [selected]);

  const focus = (id?: string) => { if (id) { setFocused(id); reveal([id], true); } };
  function onKeyDown(event: KeyboardEvent) {
    if (event.ctrlKey || event.metaKey || event.altKey || !drawn) return;
    const { boxes } = drawn.drawing, step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    const here = focused ?? marks?.chosen.values().next().value, end = ties.get(here ?? "")?.from ?? here;
    if (step && event.shiftKey) {
      // Walk round the links of the current class.
      const own = [...ties.values()].filter(({ from, to, link }) => link && (from === end || to === end)).map(({ id }) => id), place = own.indexOf(here ?? ""), by = step[0] + step[1];
      focus(own[(Math.max(place, by < 0 ? 0 : -1) + by + own.length) % own.length]);
    } else if (step) focus(end ? toward(boxes, boxes.get(end)!, step) : [...boxes.keys()][0]);
    else if (event.key === "Enter" || event.key === " ") { const item = ontology.classes.get(focused ?? "")?.item ?? ties.get(focused ?? "")?.link; if (item) choose(item); } else if (event.key === "+" || event.key === "=") zoom(1.25);
    else if (event.key === "-") zoom(0.8);
    else if (event.key === "0" || event.key === "Home") fit();
    else if (event.key === "Escape") { if (focused && !marks?.chosen.has(focused)) setFocused(undefined); else if (selected) close(); }
    else return;
    event.preventDefault();
  }

  const describe = (id = "") => {
    const term = ontology.classes.get(id), tie = ties.get(id), name = (id: string) => ontology.classes.get(id)!.item.label;
    if (term) return [term.item.label, term.records ? plural(term.records, "record") : "No records", term.item.description].filter(Boolean).join(" · ");
    if (!tie) return undefined;
    return tie.link ? [`${name(tie.from)} → ${tie.link.label} → ${name(tie.to)}`, tie.link.description].filter(Boolean).join(" · ") : `${name(tie.from)} is a kind of ${name(tie.to)}`;
  };
  // The details say more about what is selected. What lies at the bottom is told at the top, or the text would hide it.
  const told = pointed ?? focused, line = marks?.chosen.has(told ?? "") ? undefined : describe(told), spot = line && spotOf(told);
  const isLow = spot && spot.y * view.current.zoom + view.current.y > box.current!.clientHeight - 100;
  const state = (id: string) => [marks && (marks.ids.has(id) ? "marked" : "faded"), marks?.chosen.has(id) && "chosen", id === pointed && "pointed", id === focused && "focused"].filter(Boolean).map(name => " " + name).join("");
  const point = (id: string) => ({ onPointerEnter: () => setPointed(id), onPointerLeave: () => setPointed(undefined) });
  const lines = drawn ? [...ties.values()].map(tie => ({ ...tie, route: drawn.drawing.lines.get(tie.id)! })) : [], named = lines.filter(({ link }) => link);
  // All kinds of a class arrive at one tip, which is drawn once, or faded ones would add up. A marked one goes first.
  const tips = new Map(lines.toSorted((a, b) => Number(marks?.ids.has(a.id)) - Number(marks?.ids.has(b.id))).map(line => [`${line.route.tip.x} ${line.route.tip.y}`, line]));
  return <div className="canvas">
    <div ref={box} className="drawing diagram" tabIndex={0} role="application" aria-roledescription="graph" aria-label={`Graph of ${plural(drawn?.drawing.boxes.size ?? 0, "class", "classes")} and ${plural(named.length, "link")}`} aria-describedby={helpId}
      onKeyDown={onKeyDown} onBlur={() => setFocused(undefined)} {...gestures} onClick={event => { if (selected && !(event.target as Element).closest("button, .tie-line")) close(); }} onMouseDown={event => { event.preventDefault(); box.current!.focus({ preventScroll: true }); }}>
      <div ref={sheet} className="sheet">
        {drawn?.drawing.frames.map(({ title, x, y, width, height }) => <div key={title} className="frame" style={{ left: x, top: y, width, height }}>{title}</div>)}
        <svg aria-hidden="true">{lines.map(({ id, link, route: { path } }) => <g key={id} className={(link ? "tie-line" : "tie-line is-kind") + state(id)} {...point(id)} onClick={link && (() => choose(link))}>
          <path className="reach" d={path}/><path className="line" d={path}/></g>)}</svg>
        {named.map(({ id, link, text, name, route }) => <button key={id} type="button" tabIndex={-1} className={"link-name" + state(id)} {...point(id)} onClick={() => choose(link!)}
          style={{ left: route.name!.x, top: route.name!.y, ...name }}>{text}</button>)}
        {drawn && [...drawn.drawing.boxes].map(([id, { x, y }]) => {
          const { item } = ontology.classes.get(id)!;
          return <Card key={id} item={item} look={lookOf({ ...item, category: "entity", type: id })} dark={dark} state={state(id)} at={{ left: x, top: y }} {...point(id)} onClick={() => choose(item)}/>;
        })}
        {/* Above the classes, or the ring around the selected one would hide which way a line points. */}
        <svg aria-hidden="true" className="tips">{[...tips.values()].map(({ id, link, route: { tip, turn } }) =>
          <path key={id} className={(link ? "tip" : "tip is-kind") + state(id)} transform={`translate(${tip.x} ${tip.y}) rotate(${turn})`} d={link ? "M0 0L-9 -4.5V4.5Z" : "M-1 0L-11 -6V6Z"}/>)}</svg>
      </div>
    </div>
    <Controls helpId={helpId} what="the view" zoom={closer => zoom(closer ? 1.25 : 0.8)} fit={() => fit()} pan={move}
      help="Arrow keys go from class to class. With Shift, they go through the links of a class. Enter shows what it means, and Escape closes that again. Plus and minus zoom, and 0 shows everything. The list beside the graph holds the same classes and links."/>
    {line && <p className={isLow ? "readout above" : "readout"}>{line}</p>}
    <p className="unseen" aria-live="polite">{describe(focused)}</p>
  </div>;
}

/** A class looks the way its records do in Explore. */
function Card({ item, look, dark, state, at, ...events }: { item: Item; look: Look; dark: boolean; state: string; at: { left: number; top: number }; onClick: () => void; onPointerEnter: () => void; onPointerLeave: () => void }) {
  const card = cardOf(item, look, dark), shape = outline(card, ITEM);
  return <button type="button" tabIndex={-1} className={"class-card" + state} style={{ ...at, ...ITEM, color: card.ink, fontSize: card.size }} {...events}>
    <svg aria-hidden="true"><path className="halo" d={shape}/><path className="gap" d={shape}/><path d={shape} fill={card.fill}/></svg><Icon name={look.icon} size={17}/><span>{card.label}</span></button>;
}

/** The outlines that Cytoscape draws for the shapes in web/parts.tsx. */
function outline({ shape, points, radius: r }: { shape: string; points: string; radius: number }, { width: w, height: h }: Size): string {
  if (shape === "polygon") return `M${points.split(" ").map((part, i) => (Number(part) + 1) / 2 * (i % 2 ? h : w)).join(" ")}Z`;
  if (shape === "cut-rectangle") return `M${r} 0H${w - r}L${w} ${r}V${h - r}L${w - r} ${h}H${r}L0 ${h - r}V${r}Z`;
  if (shape === "barrel") return `M0 ${h / 20}V${h * 0.95}Q0 ${h} ${w / 4} ${h}H${w * 0.75}Q${w} ${h} ${w} ${h * 0.95}V${h / 20}Q${w} 0 ${w * 0.75} 0H${w / 4}Q0 0 0 ${h / 20}Z`;
  return `M${r} 0H${w - r}A${r} ${r} 0 0 1 ${w} ${r}V${h - r}A${r} ${r} 0 0 1 ${w - r} ${h}H${r}A${r} ${r} 0 0 1 0 ${h - r}V${r}A${r} ${r} 0 0 1 ${r} 0Z`;
}
