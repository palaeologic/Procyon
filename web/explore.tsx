import { useEffect, useMemo, useState } from "react";
import type { Layout } from "../contract/session";
import { Canvas } from "./canvas";
import { useAnswer, useData } from "./data";
import { Details } from "./details";
import { PathDialog } from "./dialogs";
import { useExplorer } from "./explorer";
import { contentsAsJson, linksAsCsv, save } from "./export";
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
  const { selection, work, table, message, busy, cancel, dismiss } = useExplorer();
  const [focus, setFocus] = useState(0);
  // On a narrow screen only one panel fits, so go to where something just happened.
  useEffect(() => { if (selection && !(selection.kind === "item" && selection.item.id === work?.seed.id)) setPanel("details"); }, [selection, work?.seed.id, setPanel]);
  useEffect(() => { if (work) setPanel("graph"); }, [work, setPanel]);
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
      {work ? <><Toolbar/>{table ? <Table/> : contents(work).facts.length ? <Canvas dark={dark}/> : <Beginning/>}</>
        : <Start browse={type => { setSearch({ text: "", type, category: "entity" }); setPanel("search"); }} go={go}/>}
      <div className="toast" role="status">{busy ? <><span className="loading">{busy}…</span><Button label="Stop" onClick={cancel}/></>
        : message && <><span>{message}</span><Button icon="close" label="Dismiss" hideLabel kind="quiet" onClick={dismiss}/></>}</div>
    </main>
    <Details/>
  </div>;
}

function Toolbar() {
  const { work, table, setTable, relayout, undo, redo, canUndo, canRedo, busy, selection } = useExplorer();
  const { can, graphs, snapshot, session: { notice } } = useData();
  const [dialog, setDialog] = useState<"path" | "save">();
  const drawn = contents(work!);
  const from = selection?.kind === "item" && selection.item.category === "entity" ? selection.item : work!.seed;
  return <div className="toolbar" role="toolbar" aria-label="Graph">
    <div className="switch" role="group" aria-label="Show as">
      <Button icon="explore" label="Graph" pressed={!table} onClick={() => setTable(false)}/><Button icon="table" label="Table" pressed={table} onClick={() => setTable(true)}/></div>
    <p className="tally">{plural(drawn.items.length, "record")}, {plural(drawn.facts.length, "link")}</p>
    <Button icon="undo" label="Undo" hideLabel kind="quiet" disabled={!canUndo || !!busy} onClick={undo}/><Button icon="redo" label="Redo" hideLabel kind="quiet" disabled={!canRedo || !!busy} onClick={redo}/>
    {!table && <label className="compact"><span className="unseen">Arrange</span><select value={work!.layout} onChange={event => relayout(event.target.value as Layout)}>
      <option value="radial">Around the start</option><option value="layers">In columns</option><option value="grid">In a grid</option></select></label>}
    {!table && <Button label="Tidy" title="Arrange everything again" kind="quiet" onClick={() => relayout(work!.layout)}/>}
    <Button icon="path" label="Find a path" kind="quiet" onClick={() => setDialog("path")}/>
    {can("save") && <Button icon="saved" label="Save view" kind="quiet" onClick={() => setDialog("save")}/>}
    {can("export") && drawn.facts.length > 0 && <label className="compact"><span className="unseen">Export</span><select value="" onChange={event => {
      if (event.target.value === "csv") save("procyon-links.csv", "text/csv", linksAsCsv(drawn, graphs, notice));
      if (event.target.value === "json") save("procyon-graph.json", "application/json", contentsAsJson(drawn, graphs, snapshot, notice));
    }}><option value="" disabled>Export…</option><option value="csv">Links as CSV</option><option value="json">Everything as JSON</option></select></label>}
    {dialog === "path" && <PathDialog from={from} close={() => setDialog(undefined)}/>}
    {dialog === "save" && <SaveView view={toView(work!, table)} close={() => setDialog(undefined)}/>}
  </div>;
}

/** One record and nothing around it yet: the ways on from here, with how far each one goes. */
function Beginning() {
  const { work, expand, busy, filters } = useExplorer();
  const { lookOf } = useData();
  const { seed } = work!;
  const counts = useAnswer("relationshipCounts", { id: seed.id, ...filters, limit: 100 });
  const groups = counts.all.flatMap(page => page.data?.groups ?? []);
  return <div className="beginning">
    <Mark look={lookOf(seed)} size={64}/><h2>{seed.label}</h2><p>{seed.typeLabel}</p>
    {groups.length > 0 && <><p className="lead">Choose what to follow. Nothing is loaded until you do.</p>
      <div className="ways">{groups.map(group => <button key={group.direction + group.predicate.id} type="button" disabled={!!busy} onClick={() => void expand(planFor(seed.id, group, filters))}>
        <b>{number(group.count)}</b><span>{group.predicate.label}{group.direction === "in" && <em> from</em>}<small>{group.kinds.join(" and ")}</small></span><Icon name="add" size={16}/></button>)}</div></>}
    {counts.last?.data && !groups.length && <p className="lead">No links are recorded for this record in the data you can see.</p>}
    <ListState pages={counts} what="links"/>
  </div>;
}

/** The first thing a new reader sees: what is here, and three ways in. */
function Start({ browse, go }: { browse: (type: string) => void; go: (section: "ask" | "definitions" | "saved") => void }) {
  const { types, lookOf, session, catalog, can, graphs } = useData();
  const { openView } = useExplorer();
  const example = useAnswer("describe", session.start ? { id: session.start, limit: 1 } : undefined).last?.data?.item;
  const classes = useMemo(() => types.filter(({ count }) => count > 0), [types]);
  const way = (icon: IconName, title: string, text: string, onClick: () => void) => <button type="button" onClick={onClick}><Icon name={icon} size={22}/><b>{title}</b><span>{text}</span></button>;
  if (catalog.last?.data && !graphs.length) {
    return <div className="start"><h1>There is nothing here for you yet</h1><p className="lead">You are signed in, but there is no data you can see. If you expected some, ask the person who manages access.</p></div>;
  }
  return <div className="start">
    <h1>What are you looking for?</h1>
    <p className="lead">Search on the left, or start with a class of records.</p>
    {!catalog.last?.data && <ListState pages={catalog} what="your data"/>}
    <div className="classes">{classes.map(({ item, count }) => <button key={item.id} type="button" onClick={() => browse(item.id)}>
      <Mark look={lookOf({ ...item, category: "entity", type: item.id })} size={36}/><span><b>{item.label}</b><small>{plural(count, "record")}</small></span></button>)}</div>
    <div className="ways-in">
      {example && way("explore", `Try ${example.label}`, "Open an example and follow its links.", () => void openView({ v: 1, seed: example.id, steps: [], layout: "radial", table: false }))}
      {classes.length > 0 && way("ask", "Ask a question", "Find records by how they are linked.", () => go("ask"))}
      {way("book", "Read the definitions", "See what the classes and links mean.", () => go("definitions"))}
      {can("save") && way("saved", "Open a saved view", "Pick up where you left off.", () => go("saved"))}
    </div>
  </div>;
}
