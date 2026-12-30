import { useEffect, useRef, useState } from "react";
import { Canvas } from "./canvas";
import { useAnswer, useData } from "./data";
import { Details, From, inOrder } from "./details";
import { PathDialog } from "./dialogs";
import { useExplorer } from "./explorer";
import { contentsAsJson, linksAsCsv, save } from "./export";
import { GraphMap, useGraphPlaces } from "./map";
import { Button, Icon, ListState, Mark, type IconName } from "./parts";
import { SaveView } from "./saved";
import { Search, type SearchState } from "./search";
import { Table } from "./table";
import { number, plural } from "./words";
import { contents, planFor, toView } from "./workspace";

export type Panel = "search" | "graph" | "details";

export function Explore({ dark, panel, setPanel, search, setSearch, go }: {
  dark: boolean; panel: Panel; setPanel: (panel: Panel) => void; search: SearchState; setSearch: (change: Partial<SearchState>) => void; go: (section: "ask" | "definitions" | "saved") => void;
}) {
  const { selection, work, message, busy, cancel, dismiss } = useExplorer();
  useEffect(() => {
    if (!message || message.action) return;
    const timer = setTimeout(dismiss, 7000);
    return () => clearTimeout(timer);
  }, [message, dismiss]);
  const [focus, setFocus] = useState(0);
  // On a narrow screen only one panel fits, so go to where something just happened.
  useEffect(() => { if (selection && selection.kind !== "path" && !(selection.kind === "item" && selection.item.id === work?.seed.id)) setPanel("details"); }, [selection, work?.seed.id, setPanel]);
  const before = useRef(work);
  useEffect(() => {
    const [last, path] = [before.current?.path, work?.path];
    before.current = work;
    // Whoever goes through paths of the same length in the details stays there.
    if (work && !(path && path !== last && path.input === last?.input)) setPanel("graph");
  }, [work, setPanel]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.target instanceof HTMLElement && event.target.closest("input, textarea, select, dialog")) return;
      event.preventDefault();
      setPanel("search");
      setFocus(old => old + 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setPanel]);
  return <div className="explore" data-panel={panel}>
    <Search state={search} change={setSearch} focusRequest={focus}/>
    <main className="workspace" id="main" aria-label="Graph and table">
      {work ? <Work dark={dark}/>
        : <Start browse={type => { setSearch({ text: "", type, category: "entity" }); setPanel("search"); }} go={go}/>}
      <div className="toast" role="status">{busy ? <><span className="loading">{busy}…</span><Button label="Stop" onClick={cancel}/></>
        : message && <><span>{message.text}</span>{message.action && <Button label={message.action.label} onClick={message.action.act}/>}<Button icon="close" label="Dismiss" hideLabel kind="quiet" onClick={dismiss}/></>}</div>
    </main>
    <Details/>
  </div>;
}

/** What is on the graph, in one of three ways. The map is offered only when a record on it has a place. */
function Work({ dark }: { dark: boolean }) {
  const { work, shown } = useExplorer();
  const located = useGraphPlaces();
  const mapped = located?.places.length ? located : undefined;
  return <><Toolbar map={!!mapped}/>{shown === "table" ? <Table/> : shown === "map" && mapped ? <GraphMap located={mapped} dark={dark}/> : contents(work!).facts.length ? <Canvas dark={dark}/> : <Beginning/>}</>;
}

function Toolbar({ map }: { map: boolean }) {
  const { work, shown, setShown, undo, redo, canUndo, canRedo, busy, selection } = useExplorer();
  const { can, graphs, snapshot, session: { notice } } = useData();
  const [dialog, setDialog] = useState<"path" | "save">();
  const drawn = contents(work!);
  const from = selection?.kind === "item" && selection.item.category === "entity" ? selection.item : work!.seed;
  return <div className="toolbar" role="toolbar" aria-label="Graph">
    <div className="switch" role="group" aria-label="Show as">
      <Button icon="explore" label="Graph" pressed={shown === "graph" || shown === "map" && !map} onClick={() => setShown("graph")}/><Button icon="table" label="Table" pressed={shown === "table"} onClick={() => setShown("table")}/>
      {map && <Button icon="map" label="Map" pressed={shown === "map"} onClick={() => setShown("map")}/>}</div>
    <Button icon="undo" label="Undo" hideLabel kind="quiet" disabled={!canUndo || !!busy} onClick={undo}/><Button icon="redo" label="Redo" hideLabel kind="quiet" disabled={!canRedo || !!busy} onClick={redo}/><span className="spacer"/>
    <Button icon="path" label="Find a path" kind="quiet" onClick={() => setDialog("path")}/>
    {can("save") && <Button icon="saved" label="Save view" kind="quiet" onClick={() => setDialog("save")}/>}
    {can("export") && drawn.facts.length > 0 && <span className="compact"><select aria-label="Export" value="" onChange={event => {
      if (event.target.value === "csv") save("procyon-links.csv", "text/csv", linksAsCsv(drawn, graphs, notice));
      if (event.target.value === "json") save("procyon-graph.json", "application/json", contentsAsJson(drawn, graphs, snapshot, notice));
    }}><option value="" disabled>Export…</option><option value="csv">Links as CSV</option><option value="json">Everything as JSON</option></select></span>}
    {dialog === "path" && <PathDialog from={from} close={() => setDialog(undefined)}/>}
    {dialog === "save" && <SaveView view={toView(work!, shown)} close={() => setDialog(undefined)}/>}
  </div>;
}

/** One record and nothing around it yet: the ways on from here, with how far each one goes. */
function Beginning() {
  const { work, expand, busy, filters } = useExplorer();
  const { lookOf } = useData();
  const { seed } = work!;
  const counts = useAnswer("relationshipCounts", { id: seed.id, ...filters, limit: 100 });
  const groups = inOrder(counts.all.flatMap(page => page.data?.groups ?? []));
  return <div className="beginning">
    <Mark look={lookOf(seed)} size={64}/><h2>{seed.label}</h2><p>{seed.typeLabel}</p>
    {groups.length > 0 && <><p className="lead">Choose what to follow. Nothing is loaded until you do.</p>
      <div className="ways">{groups.map(group => <button key={group.direction + group.predicate.id} type="button" disabled={!!busy} onClick={() => void expand(planFor(seed.id, group, filters))}>
        <b>{number(group.count)}</b><span>{group.predicate.label}<From group={group}/><small>{group.kinds.join(" and ")}</small></span><Icon name="add" size={16}/></button>)}</div></>}
    {counts.last?.data && !groups.length && <p className="lead">No links are recorded for this record in the data you can see.</p>}
    <ListState pages={counts} what="links"/>
  </div>;
}

/** Classes on the start page before someone asks for all of them. */
const FIRST = 12;

/** The first thing a new reader sees: what is here, and three ways in. */
function Start({ browse, go }: { browse: (type: string) => void; go: (section: "ask" | "definitions" | "saved") => void }) {
  const { types, entries, lookOf, session, catalog, can, graphs } = useData();
  const { openView } = useExplorer();
  const [all, setAll] = useState(false);
  // A class without records of its own would only repeat those of narrower classes.
  const own = new Set(entries.filter(({ graph }) => graph.role === "records").flatMap(({ contents }) => contents.map(({ item }) => item.id)));
  const example = useAnswer("describe", session.start ? { id: session.start, limit: 1 } : undefined).last?.data?.item;
  const classes = types.filter(({ item }) => own.has(item.id)).sort((a, b) => b.count - a.count);
  const way = (icon: IconName, title: string, text: string, onClick: () => void) => <button type="button" onClick={onClick}><Icon name={icon} size={22}/><b>{title}</b><span>{text}</span></button>;
  if (catalog.last?.data && !graphs.length) {
    return <div className="start"><h1>There is nothing here for you yet</h1><p className="lead">You are signed in, but there is no data you can see. If you expected some, ask the person who manages access.</p></div>;
  }
  return <div className="start">
    <h1>What are you looking for?</h1>
    <p className="lead">Search on the left, or start with a class of records.</p>
    {!catalog.last?.data && <ListState pages={catalog} what="your data"/>}
    <div className="classes">{classes.slice(0, all ? undefined : FIRST).map(({ item, count }) => <button key={item.id} type="button" onClick={() => browse(item.id)}>
      <Mark look={lookOf({ ...item, category: "entity", type: item.id })} size={36}/><span><b>{item.label}</b><small>{plural(count, "record")}</small></span></button>)}</div>
    {classes.length > FIRST && !all && <p className="row more"><Button label={`Show all ${number(classes.length)} classes`} onClick={() => setAll(true)}/></p>}
    <div className="ways-in">
      {example && way("explore", `Try ${example.label}`, "Open an example and follow its links.", () => void openView({ v: 1, seed: example.id, steps: [], layout: "radial", table: false }))}
      {classes.length > 0 && way("ask", "Ask a question", "Find records by how they are linked.", () => go("ask"))}
      {way("book", "Read the definitions", "See what the classes and links mean.", () => go("definitions"))}
      {can("save") && way("saved", "Open a saved view", "Pick up where you left off.", () => go("saved"))}
    </div>
  </div>;
}
