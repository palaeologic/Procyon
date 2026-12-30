import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { LIMITS, type Item, type Outputs, type Place } from "../contract/explorer";
import { ask } from "./api";
import { draw, fit, gather, isNearest, markSize, placeNames, project, readOutline, within, yardstick, zoomed, type Cluster, type Outline, type Point, type Size, type View } from "./atlas";
import { Steps } from "./canvas";
import { useAnswer, useData } from "./data";
import { useExplorer } from "./explorer";
import type { Pages } from "./pages";
import { Button, Icon, ListState, Mark } from "./parts";
import type { Question } from "./question";
import { number, plural } from "./words";
import { contents } from "./workspace";
import outlineFile from "./world.txt" with { type: "file" };

/** Places to show, and how many there are when that is more than one map can hold. */
export type Located = Outputs["places"] & { total: number };
interface Spot extends Point { key: string; place: Place; count: number }

const keyOf = ({ latitude, longitude }: Place) => `${latitude} ${longitude}`;
const nameOf = ({ of, owners }: Place) => of.label + (owners > 1 ? ` and ${number(owners - 1)} more` : "");
const degrees = (value: number, [plus, minus]: string) => `${Math.abs(value).toLocaleString("en-GB", { maximumFractionDigits: 5 })}° ${value < 0 ? minus : plus}`;
const coordinates = ({ latitude, longitude }: Place) => `${degrees(latitude, "NS")}, ${degrees(longitude, "EW")}`;

let loading: Promise<Outline> | undefined;
/** Loaded once, from this server, when someone opens the first map. */
const loadOutline = () => loading ??= fetch(outlineFile).then(async response => {
  if (!response.ok) throw new Error("No outline");
  return readOutline(await response.text());
}).catch(error => { loading = undefined; throw error; });

interface Props {
  located: Located;
  dark: boolean;
  /** Shows one record. A place with only one leads straight to it. */
  pick: (item: Item) => void;
  /** Everything at one place, for when it is opened. */
  list: (place: Place) => ReactNode;
  /** Identifier of the record that is selected elsewhere. */
  current?: string;
  /** The page around the map scrolls, so the wheel belongs to the page until someone uses the map. */
  embedded?: boolean;
}

/** Records on an outline of the world, and the same ones in a table for everyone who can't use the picture. */
function PlacesMap({ located, dark, pick, list, current, embedded = false }: Props) {
  const { places, total } = located;
  const { lookOf } = useData();
  const spots = useMemo(() => places.map((place): Spot => ({ ...project(place.latitude, place.longitude), key: keyOf(place), place, count: place.count })), [places]);
  const [opened, setOpened] = useState<string>();
  /** Places that lie too close together for the map to tell them apart. */
  const [only, setOnly] = useState<string[]>();
  const table = useRef<HTMLDivElement>(null);
  const holding = spots.find(({ place }) => current !== undefined && place.ids?.includes(current))?.key;
  const row = (key: string) => table.current?.querySelector<HTMLElement>(`[data-place="${key}"]`);
  const open = ({ key, place }: Spot, byKey: boolean) => {
    setOnly(undefined);
    setOpened(key);
    // Within a page, a click on the map only finds the row. Leaving for the graph takes a click on the name.
    if (place.count === 1 && !embedded) return pick(place.first);
    setTimeout(() => {
      row(key)?.scrollIntoView({ block: "nearest" });
      if (byKey) row(key)?.querySelector("button")?.focus();
    });
  };
  const rows = only ? spots.filter(({ key }) => only.includes(key)) : spots;
  return <div className={embedded ? "map-view embedded" : "map-view"}>
    <Atlas spots={spots} chosen={opened ?? holding} dark={dark} embedded={embedded} open={open} listOnly={cluster => { setOnly(cluster.places.map(({ key }) => key)); table.current?.focus(); }}/>
    <div className="map-table" ref={table} role="region" aria-label="Places on the map" tabIndex={0}>
      <Counts located={located}/>
      {only && <p className="partial"><span>These {number(only.length)} places are too close together for this map.</span><Button label="Show all places" onClick={() => setOnly(undefined)}/></p>}
      <table>
        <caption>{plural(rows.length, "place")}{total > places.length && `, the ones with the most records of ${number(total)}. Narrow the question to see others`}</caption>
        <thead><tr><th scope="col">Records</th><th scope="col">Place</th></tr></thead>
        <tbody>{rows.map(({ key, place }) => {
          const isOpen = opened === key && place.count > 1;
          const own = place.linked === 0 && place.owners === 1;
          return [<tr key={key} data-place={key} aria-current={key === (opened ?? holding) || undefined}>
            <td>{place.count === 1 ? <span className="named"><Mark look={lookOf(place.first)} size={24}/><button type="button" className="cell" onClick={() => { setOpened(key); pick(place.first); }}>{place.first.label}</button></span>
              : <button type="button" className="cell opens" aria-expanded={isOpen} onClick={() => setOpened(isOpen ? undefined : key)}><Icon name={isOpen ? "down" : "right"} size={15}/>{plural(place.count, "record")}</button>}</td>
            <td>{own ? <em>Its own position</em> : <>{nameOf(place)}{place.by.length > 0 && <small> {place.by.map(({ label }) => label).join(", ")}</small>}</>}
              <small className="coordinates">{coordinates(place)}</small></td></tr>,
          isOpen && <tr key={key + " open"} className="inside"><td colSpan={2}>{list(place)}</td></tr>];
        })}</tbody>
      </table>
    </div>
  </div>;
}

/** What is on the map, what isn't, and why. */
function Counts({ located: { own, linked, unusable, missing, repeated } }: { located: Located }) {
  const all = own + linked + unusable + missing;
  return <p className="hint">{[
    linked ? `${linked === all ? `${linked === 1 ? "This record has" : "These records have"} no coordinates` : `${plural(linked, "record has", "records have")} no coordinates`} and ${linked === 1 ? "is" : "are"} shown at the place of a record ${linked === 1 ? "it links" : "they link"} to.` : "",
    repeated ? `${plural(repeated, "record links", "records link")} to more than one place and ${repeated === 1 ? "is" : "are"} shown at each.` : "",
    unusable ? `${plural(unusable, "record isn't", "records aren't")} on the map, because ${unusable === 1 ? "its" : "their"} coordinates are out of range, half missing or contradict each other.` : "",
    missing ? `${plural(missing, "record has", "records have")} no place.` : "",
  ].filter(Boolean).join(" ")}</p>;
}

function Atlas({ spots, chosen, dark, embedded, open, listOnly }: {
  spots: Spot[]; chosen?: string; dark: boolean; embedded: boolean; open: (spot: Spot, byKey: boolean) => void; listOnly: (cluster: Cluster<Spot>) => void;
}) {
  const { lookOf } = useData();
  const box = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null), helpId = useId();
  const [size, setSize] = useState<Size>();
  const [view, setView] = useState<View>({ x: 0.5, y: 0.4, scale: 700 });
  const [outline, setOutline] = useState<Outline>();
  const [failed, setFailed] = useState(false);
  const [help, setHelp] = useState(false);
  const [pointed, setPointed] = useState<string>();
  const [focused, setFocused] = useState<string>();
  const { x, y, scale } = view;

  useEffect(() => {
    loadOutline().then(setOutline, () => setFailed(true));
    // A map that was hidden for a moment comes back as it was left.
    const watch = new ResizeObserver(([{ contentRect: { width, height } }]) => { if (width) setSize(old => old?.width === width && old.height === height ? old : { width, height }); });
    watch.observe(box.current!);
    return () => watch.disconnect();
  }, []);
  // Look at everything again when other places arrive, but not when the same ones come with more records.
  const keys = spots.map(({ key }) => key).join();
  const everywhere = useMemo(() => keys ? keys.split(",").map(key => { const [latitude, longitude] = key.split(" ").map(Number); return project(latitude, longitude); }) : [], [keys]);
  useEffect(() => { if (size) setView(fit(everywhere, size)); }, [everywhere, size]);
  useEffect(() => {
    if (!size || !outline) return;
    const context = canvas.current!.getContext("2d")!, sharp = window.devicePixelRatio || 1, style = getComputedStyle(box.current!);
    canvas.current!.width = size.width * sharp;
    canvas.current!.height = size.height * sharp;
    context.scale(sharp, sharp);
    const [land, coast, border] = ["--land", "--coast", "--border"].map(name => style.getPropertyValue(name));
    draw(context, outline, view, size, { land, coast, border });
  }, [outline, view, size, dark]);

  const clusters = useMemo(() => gather(spots, scale), [spots, scale]);
  const names = useMemo(() => clusters.map(({ places: [{ place }, ...others] }) => nameOf(place) + (others.length ? ` + ${number(others.length)}` : "")), [clusters]);
  const sides = useMemo(() => placeNames(clusters.map(({ x, y, count }, i) => ({ x, y, count, name: names[i] })), scale), [clusters, names, scale]);
  const { width, height } = size ?? { width: 0, height: 0 };
  const place = (point: Point) => ({ left: (point.x - x) * scale + width / 2, top: (point.y - y) * scale + height / 2 });
  const holds = (cluster: Cluster<Spot>, key?: string) => key !== undefined && cluster.places.some(spot => spot.key === key);

  const zoom = (factor: number, dx = 0, dy = 0) => { if (size) setView(old => zoomed(old, factor, size, dx, dy)); };
  const pan = (dx: number, dy: number) => { if (size) setView(old => within({ ...old, x: old.x - dx / old.scale, y: old.y - dy / old.scale }, size)); };
  const activate = (cluster: Cluster<Spot>, byKey: boolean) => {
    if (cluster.places.length === 1) return open(cluster.places[0], byKey);
    const closer = fit(cluster.places, size!, Infinity);
    if (gather(cluster.places, closer.scale).length === 1) return listOnly(cluster);
    setView(closer);
  };

  // Fingers and the mouse move the map. A second finger zooms around the first.
  const pointers = useRef(new Map<number, Point>()), start = useRef<Point>({ x: 0, y: 0 }), moved = useRef(false);
  const at = (event: { clientX: number; clientY: number }): Point => {
    const { left, top } = box.current!.getBoundingClientRect();
    return { x: event.clientX - left - width / 2, y: event.clientY - top - height / 2 };
  };
  const onPointerDown = (event: PointerEvent) => {
    if (event.button) return;
    if (!pointers.current.size) [start.current, moved.current] = [at(event), false];
    pointers.current.set(event.pointerId, at(event));
  };
  const onPointerMove = (event: PointerEvent) => {
    const before = pointers.current.get(event.pointerId), now = at(event);
    if (!before) return;
    if (!moved.current && Math.hypot(now.x - start.current.x, now.y - start.current.y) < 5) return;
    moved.current = true;
    box.current!.setPointerCapture(event.pointerId);
    const other = [...pointers.current].find(([id]) => id !== event.pointerId)?.[1];
    if (other) zoom(Math.hypot(now.x - other.x, now.y - other.y) / Math.max(Math.hypot(before.x - other.x, before.y - other.y), 1), other.x, other.y);
    else pan(now.x - before.x, now.y - before.y);
    pointers.current.set(event.pointerId, now);
  };
  const release = (event: PointerEvent) => { pointers.current.delete(event.pointerId); };
  /** Letting go of the map over a mark is no click on it. */
  const onClickCapture = (event: MouseEvent) => {
    if (moved.current) event.stopPropagation();
    moved.current = false;
  };
  const wheel = useRef<(event: WheelEvent) => void>(undefined);
  wheel.current = event => {
    if (embedded && !event.ctrlKey && !event.metaKey && !box.current!.contains(document.activeElement)) return;
    event.preventDefault();
    const { x, y } = at(event);
    zoom(Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.002)), x, y);
  };
  useEffect(() => {
    // React listens to the wheel in a way that can't stop the page from scrolling.
    const element = box.current!, listen = (event: WheelEvent) => wheel.current!(event);
    element.addEventListener("wheel", listen, { passive: false });
    return () => element.removeEventListener("wheel", listen);
  }, []);

  function onKeyDown(event: KeyboardEvent) {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    const here = clusters.find(cluster => holds(cluster, focused));
    if (step && event.shiftKey) pan(-80 * step[0], -80 * step[1]);
    else if (step) {
      const next = here ? toward(clusters, here, step) : clusters[0];
      if (!next) return event.preventDefault();
      setFocused(next.places[0].key);
      const { left, top } = place(next);
      if (left < 24 || top < 24 || left > width - 24 || top > height - 24) setView(old => within({ ...old, x: next.x, y: next.y }, size!));
    } else if (event.key === "Enter" || event.key === " ") { if (here) activate(here, true); } else if (event.key === "+" || event.key === "=") zoom(1.5);
    else if (event.key === "-") zoom(1 / 1.5);
    else if (event.key === "0" || event.key === "Home") setView(fit(everywhere, size!));
    else if (event.key === "Escape") setFocused(undefined);
    else return;
    event.preventDefault();
  }

  const describe = (cluster?: Cluster<Spot>) => {
    if (!cluster) return undefined;
    const [{ place }, ...others] = cluster.places;
    if (others.length) return `${nameOf(place)} and ${plural(others.length, "other place")} · ${plural(cluster.count, "record")}. Select to come closer.`;
    const by = place.by.length ? `, linked by ${place.by.map(({ label }) => label).join(" or ")}` : "";
    return `${place.count === 1 && place.linked ? `${place.first.label} at ${nameOf(place)}` : nameOf(place)}${place.count > 1 ? ` · ${plural(place.count, "record")}` : ""}${by} · ${coordinates(place)}`;
  };
  const spoken = describe(clusters.find(cluster => holds(cluster, focused)));
  const line = describe(clusters.find(cluster => holds(cluster, pointed))) ?? spoken ?? describe(clusters.find(cluster => holds(cluster, chosen)));
  const { kilometres, pixels } = yardstick(view);
  return <div className="map"><div className="map-frame">
    <div ref={box} className="map-area" tabIndex={0} role="application" aria-roledescription="map" aria-label={`Map of ${plural(spots.length, "place")}`} aria-describedby={helpId}
      onKeyDown={onKeyDown} onBlur={() => setFocused(undefined)} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={release} onPointerCancel={release} onClickCapture={onClickCapture}
      onDoubleClick={event => { const { x, y } = at(event); zoom(2, x, y); }}>
      <canvas ref={canvas} aria-hidden="true"/>
      {size && clusters.map((cluster, i) => {
        const [{ key, place: first }] = cluster.places, at = place(cluster), diameter = markSize(cluster.count);
        if (at.left < -diameter || at.top < -diameter || at.left > width + diameter || at.top > height + diameter) return null;
        const alone = cluster.count === 1, { ink, fill, darkInk, darkFill, icon } = lookOf(first.first);
        const colors = alone ? { "--ink": dark ? darkInk : ink, "--fill": dark ? darkFill : fill } : {};
        const state = [cluster.places.length > 1 && "several", alone && "alone", holds(cluster, chosen) && "chosen", holds(cluster, focused) && "focused"].filter(Boolean).join(" ");
        return <button key={key} type="button" tabIndex={-1} className={`map-mark ${state}`}
          style={{ left: at.left, top: at.top, width: diameter, height: diameter, ...colors } as React.CSSProperties} onClick={() => activate(cluster, false)} onDoubleClick={event => event.stopPropagation()}
          onPointerEnter={() => setPointed(key)} onPointerLeave={() => setPointed(undefined)}>
          {alone ? <><Icon name={icon} size={16}/>{first.linked > 0 && <span className="unseen">{first.first.label} at </span>}</> : <>{number(cluster.count)}<span className="unseen"> records, </span></>}
          <span className={sides[i] ? `map-name ${sides[i]}` : "unseen"}>{names[i]}</span>{cluster.places.length > 1 && <span className="unseen"> more</span>}</button>;
      })}
    </div>
    <div className="canvas-tools" role="group" aria-label="View">
      <Button icon="add" label="Zoom in" hideLabel kind="quiet" onClick={() => zoom(1.6)}/>
      <Button icon="remove" label="Zoom out" hideLabel kind="quiet" onClick={() => zoom(1 / 1.6)}/>
      <Button icon="fit" label="Show every place" hideLabel kind="quiet" onClick={() => setView(fit(everywhere, size!))}/>
      <Button icon="keyboard" label="Moving around" hideLabel kind="quiet" pressed={help} onClick={() => setHelp(!help)}/>
    </div>
    <div className={help ? "canvas-help" : "unseen"} id={helpId}>
      <p>Arrow keys go from place to place. With Shift, they move the map. Enter opens a place, or comes closer where several share a mark. Plus and minus zoom, and 0 shows every place. The table holds the same records.</p>
      {help && <Steps title="Move the map" go={([x, y]) => pan(-80 * x, -80 * y)}/>}
    </div>
    <div className="map-foot"><span className="yardstick" style={{ width: pixels }}>{number(kilometres)} km</span>
      <p role="status">{failed ? "The outline of the world couldn't be loaded. The places are still where they belong." : isNearest(view) ? "This is as close as the map goes. It is for orientation, not for finding a street." : ""}</p></div></div>
    <p className="detail-line"><span>{line ?? "Point at a mark to read what is there."}</span><small>Outline: Natural Earth. Country lines are only for orientation.</small></p>
    <p className="unseen" aria-live="polite">{spoken}</p>
  </div>;
}

/** The closest mark in the direction of an arrow key. */
function toward(clusters: Cluster<Spot>[], from: Cluster<Spot>, [dx, dy]: number[]): Cluster<Spot> | undefined {
  let best: { cluster: Cluster<Spot>; cost: number } | undefined;
  for (const cluster of clusters) {
    const [x, y] = [cluster.x - from.x, cluster.y - from.y], along = x * dx + y * dy, cost = along + 2 * Math.abs(x * dy + y * dx);
    if (cluster !== from && along > 0 && (!best || cost < best.cost)) best = { cluster, cost };
  }
  return best?.cluster;
}

/** Where the records on the graph are. Asked in parts, because a request has a limit. Undefined until it is known. */
export function useGraphPlaces(): Located | undefined {
  const { work } = useExplorer();
  const { snapshot } = useData();
  const possible = !!useAnswer("schema", {}).last?.data?.places;
  const ids = useMemo(() => work && possible ? contents(work).items.map(({ id }) => id) : [], [work, possible]);
  const key = ids.join();
  const [found, setFound] = useState<{ key: string; located: Located }>();
  useEffect(() => {
    if (!key) return;
    const leave = new AbortController(), wanted = key.split(",");
    const timer = setTimeout(() => void (async () => {
      const located: Located = { places: [], own: 0, linked: 0, unusable: 0, missing: 0, repeated: 0, total: 0 };
      const known = new Map<string, Place>();
      for (let from = 0; from < wanted.length; from += LIMITS.maxPage) {
        const part = { ids: wanted.slice(from, from + LIMITS.maxPage), limit: LIMITS.maxPage };
        for (let cursor: string | undefined, first = true; first || cursor; first = false) {
          const { data, next } = await ask("places", { ...part, cursor }, snapshot, leave.signal);
          if (!data) return;
          if (first) for (const count of ["own", "linked", "unusable", "missing", "repeated"] as const) located[count] += data[count];
          for (const place of data.places) known.set(keyOf(place), join(known.get(keyOf(place)), place));
          cursor = next;
        }
      }
      located.places = [...known.values()].sort((a, b) => b.count - a.count);
      located.total = known.size;
      if (!leave.signal.aborted) setFound({ key, located });
    })().catch(() => { /* Without an answer there is no map to offer. The graph and the table say what is wrong. */ }), 120);
    return () => { clearTimeout(timer); leave.abort(); };
  }, [key, snapshot]);
  // The last map stays while a graph that has just grown is looked up.
  return key ? found?.located : undefined;
}

/** One place that two parts of the graph have in common. */
function join(one: Place | undefined, other: Place): Place {
  if (!one) return other;
  const by = [...one.by, ...other.by.filter(({ id }) => !one.by.some(known => known.id === id))];
  return { ...one, owners: Math.max(one.owners, other.owners), count: one.count + other.count, linked: one.linked + other.linked, by, ids: [...one.ids ?? [], ...other.ids ?? []] };
}

const order = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

export function GraphMap({ located, dark }: { located: Located; dark: boolean }) {
  const { work, selection, show } = useExplorer();
  const { lookOf } = useData();
  const items = new Map(contents(work!).items.map(item => [item.id, item]));
  const pick = (item: Item) => show({ kind: "item", item });
  const current = selection?.kind === "item" ? selection.item.id : undefined;
  return <PlacesMap located={located} dark={dark} pick={pick} current={current} list={({ ids = [] }) => <ul className="place-records">
    {ids.flatMap(id => items.get(id) ?? []).sort((a, b) => order.compare(a.label, b.label)).map(item => <li key={item.id}><Mark look={lookOf(item)} size={24}/>
      <button type="button" className="cell" aria-current={item.id === current || undefined} onClick={() => pick(item)}>{item.label}</button></li>)}</ul>}/>;
}

/** Where the records that answer a question are. */
export function AnswerMap({ question, pages, dark, open }: { question: Question; pages: Pages<"places">; dark: boolean; open: (item: Item) => void }) {
  const { all, last, loading, more } = pages;
  const places = useMemo(() => all.flatMap(page => page.data?.places ?? []), [all]);
  const room = places.length < LIMITS.places;
  useEffect(() => { if (last?.next && room && !loading) more(); }, [last, room, loading, more]);
  if (!last?.data) return <ListState pages={pages} what="places"/>;
  return <PlacesMap located={{ ...last.data, places, total: last.total ?? places.length }} dark={dark} pick={open} embedded list={place => <Here question={question} place={place} open={open}/>}/>;
}

function Here({ question, place: { latitude, longitude }, open }: { question: Question; place: Place; open: (item: Item) => void }) {
  const { lookOf } = useData();
  const answer = useAnswer("pattern", { ...question, at: { latitude, longitude }, limit: 50 });
  return <><ul className="place-records">{answer.all.flatMap(page => page.data?.matches ?? []).map(({ item }) => <li key={item.id}><Mark look={lookOf(item)} size={24}/>
    <button type="button" className="cell" onClick={() => open(item)}>{item.label}</button></li>)}</ul><ListState pages={answer} what="records"/></>;
}
