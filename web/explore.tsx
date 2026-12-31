import { useEffect, useRef, useState } from "react";
import { Canvas } from "./canvas";
import { Contents } from "./contents";
import { useData } from "./data";
import { Details } from "./details";
import { PathDialog } from "./dialogs";
import { useExplorer } from "./explorer";
import { contentsAsJson, linksAsCsv, save } from "./export";
import { GraphMap, useGraphPlaces } from "./map";
import { Button, Icon } from "./parts";
import { SaveView } from "./saved";
import { isLooking, Results, SearchBar, type SearchState } from "./search";
import { Start, type Place } from "./start";
import { Table } from "./table";
import { contents, toView } from "./workspace";

export type Panel = "search" | "graph" | "details";

export function Explore({ dark, panel, setPanel, search, setSearch, go }: {
  dark: boolean; panel: Panel; setPanel: (panel: Panel) => void; search: SearchState; setSearch: (change: Partial<SearchState>) => void; go: (place: Place) => void;
}) {
  const { selection, work, message, dismiss } = useExplorer();
  useEffect(() => {
    if (!message || message.action && !message.passing) return;
    const timer = setTimeout(dismiss, message.passing ? 12_000 : 7000);
    return () => clearTimeout(timer);
  }, [message, dismiss]);
  const [folded, setFolded] = useState(false);
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const input = useRef<HTMLInputElement>(null), middle = useRef<HTMLElement>(null);
  // On a narrow screen only one panel fits, so go to where something just happened.
  useEffect(() => { if (selection && selection.kind !== "path" && !(selection.kind === "item" && selection.item.id === work?.seed.id)) setPanel("details"); }, [selection, work?.seed.id, setPanel]);
  const before = useRef(work);
  useEffect(() => {
    const [last, path] = [before.current?.path, work?.path];
    // What had the focus on the first page is gone, so whoever uses the keyboard goes on from the graph.
    if (work && !before.current) middle.current?.focus({ preventScroll: true });
    before.current = work;
    // Whoever goes through paths of the same length in the details stays there.
    if (work && !(path && path !== last && path.input === last?.input)) setPanel("graph");
  }, [work, setPanel]);
  useEffect(() => { if (!selection && panel === "details") setPanel("graph"); }, [selection, panel, setPanel]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.target instanceof HTMLElement && event.target.closest("input, textarea, select, dialog")) return;
      event.preventDefault();
      setPanel("search");
      setFolded(false);
      setTimeout(() => input.current?.focus());
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setPanel]);
  if (!work) return <div className="explore first scrolls"><Start search={search} change={setSearch} go={go} input={input}/><Toast/></div>;
  const toggle = (key: string) => setOff(old => { const next = new Set(old); if (!next.delete(key)) next.add(key); return next; });
  return <div className="explore" data-panel={panel} data-folded={folded || undefined}>
    <aside className="search" aria-label="Search and contents">
      <div className="search-top"><SearchBar state={search} change={setSearch} input={input} hint="Name or code"/></div>
      <div className="scrolls">{isLooking(search)
        ? <Results state={search} change={setSearch} define={() => go("definitions")}/>
        : <Contents dark={dark} off={off} toggle={toggle}/>}</div>
    </aside>
    <main className="workspace" id="main" aria-label="Graph and table" tabIndex={-1} ref={middle}><Work dark={dark} off={off} folded={folded} fold={() => setFolded(!folded)}/><Toast/></main>
    <Details/>
  </div>;
}

/** What is going on, what just happened, and what to do next. */
function Toast() {
  const { message, busy, cancel, dismiss } = useExplorer();
  return <div className={!busy && message?.seen ? "unseen" : "toast"} role="status">{busy ? <><span className="loading">{busy}…</span><Button label="Stop" onClick={cancel}/></>
    : message?.seen ? message.text : message && <><span>{message.text}</span>{message.action && <Button label={message.action.label} onClick={message.action.act}/>}<Button icon="close" label="Dismiss" hideLabel kind="quiet" onClick={dismiss}/></>}</div>;
}

/** What is on the graph, in one of three ways. The map is offered only when a record on it has a place. */
function Work({ dark, off, folded, fold }: { dark: boolean; off: ReadonlySet<string>; folded: boolean; fold: () => void }) {
  const { shown } = useExplorer();
  const located = useGraphPlaces();
  const mapped = located?.places.length ? located : undefined;
  return <><Toolbar map={!!mapped} folded={folded} fold={fold}/>{shown === "table" ? <Table/> : shown === "map" && mapped ? <GraphMap located={mapped} dark={dark}/> : <Canvas dark={dark} off={off}/>}</>;
}

function Toolbar({ map, folded, fold }: { map: boolean; folded: boolean; fold: () => void }) {
  const { work, shown, setShown, undo, redo, canUndo, canRedo, busy, selection, clear } = useExplorer();
  const { can, graphs, snapshot, session: { notice } } = useData();
  const [dialog, setDialog] = useState<"path" | "save">();
  const drawn = contents(work!);
  const from = selection?.kind === "item" && selection.item.category === "entity" ? selection.item : work!.seed;
  return <div className="toolbar" role="toolbar" aria-label="Graph">
    <span className="fold"><Button icon="panel" label={folded ? "Show the search and what is on the graph" : "Hide the search and what is on the graph"} hideLabel kind="quiet" pressed={!folded} onClick={fold}/></span>
    <div className="switch" role="group" aria-label="Show as">
      <Button icon="explore" label="Graph" pressed={shown === "graph" || shown === "map" && !map} onClick={() => setShown("graph")}/><Button icon="table" label="Table" pressed={shown === "table"} onClick={() => setShown("table")}/>
      {map && <Button icon="map" label="Map" pressed={shown === "map"} onClick={() => setShown("map")}/>}</div>
    <Button icon="undo" label="Undo" hideLabel kind="quiet" disabled={!canUndo || !!busy} onClick={undo}/><Button icon="redo" label="Redo" hideLabel kind="quiet" disabled={!canRedo || !!busy} onClick={redo}/><span className="spacer"/>
    <span className="lasting"><Button icon="path" label="Find a path" kind="quiet" title="Find how two records are connected" onClick={() => setDialog("path")}/></span>
    {can("save") && <Button icon="saved" label="Save view" kind="quiet" onClick={() => setDialog("save")}/>}
    {can("export") && drawn.facts.length > 0 && <span className="export"><Icon name="save"/><select aria-label="Export" title="Export" value="" onChange={event => {
      if (event.target.value === "csv") save("procyon-links.csv", "text/csv", linksAsCsv(drawn, graphs, notice));
      if (event.target.value === "json") save("procyon-graph.json", "application/json", contentsAsJson(drawn, graphs, snapshot, notice));
    }}><option value="" disabled>Export</option><option value="csv">Links as CSV</option><option value="json">Everything as JSON</option></select></span>}
    <Button icon="home" label="Start over" kind="quiet" onClick={clear}/>
    {dialog === "path" && <PathDialog from={from} close={() => setDialog(undefined)}/>}
    {dialog === "save" && <SaveView view={toView(work!, shown)} close={() => setDialog(undefined)}/>}
  </div>;
}
