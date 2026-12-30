import { useCallback, useEffect, useRef, useState } from "react";
import type { Category, Fact, Filters, Group, Inputs, Item, Status } from "../contract";
import { Tools, rpc, type Account, type View } from "../extras/client";
import {
  append, include, keyFor, planFor, start, toView,
  type Layout, type Workspace, type Position,
} from "./model";
import { Control, date, Icon, Logo, whyIncomplete } from "./ui";
import { usePages } from "./usePages";
import { Discover, GraphCatalog, Pager, PathDialog } from "./Discover";
import { Inspector, type Selection } from "./Inspector";
import { Drawing, FactsTable } from "./Drawing";

function layoutFor(value: string): Layout {
  return value === "layers" || value === "grid" ? value : "radial";
}
function theme() {
  return document.documentElement.dataset.theme === "dark"
    || (!document.documentElement.dataset.theme && matchMedia("(prefers-color-scheme: dark)").matches);
}
function must<T>(reply: Status & { data?: T }, noun: string): T {
  if (!reply.data) throw new Error(whyIncomplete(reply, noun));
  return reply.data;
}

export default function Explorer({ session }: { session: Account }) {
  const [dark, setDark] = useState(theme);
  useEffect(() => { document.documentElement.dataset.theme = dark ? "dark" : "light"; }, [dark]);
  const catalog = usePages("catalog", { limit: 500 });
  const snapshot = catalog.last?.snapshot;
  const graphs = catalog.last?.graphs ?? [];
  const [state, setState] = useState<Workspace>();
  const [history, setHistory] = useState<Workspace[]>([]);
  const [ahead, setAhead] = useState<Workspace[]>([]);
  const [selection, select] = useState<Selection>();
  const [table, showTable] = useState(false);
  const [panel, setPanel] = useState<"search" | "inspect" | "canvas">("search");
  const [modal, setModal] = useState<"catalog" | "path">();
  const [filters, setFilters] = useState<Filters>({});
  const [category, setCategory] = useState<Category>();
  const [busy, setBusy] = useState("");
  const [message, notify] = useState("");
  const selectedNode = selection?.tag === "node" ? selection.node : undefined;
  const relations = usePages("relationshipCounts", selectedNode && snapshot
    ? { id: selectedNode.id, ...filters } : undefined, snapshot);
  const controller = useRef<AbortController | null>(null);
  const started = useRef(false);
  useEffect(() => () => controller.current?.abort(), []);

  const run = useCallback(async (task: string, operation: (signal: AbortSignal) => Promise<void>) => {
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    setBusy(task);
    notify("");
    try {
      await operation(current.signal);
    } catch (error) {
      if (!current.signal.aborted) notify(error instanceof Error && error.name === "Error"
        ? error.message : "The request could not finish. Please try again.");
    } finally {
      if (!current.signal.aborted) setBusy("");
    }
  }, []);

  const restore = useCallback((view: View) => {
    if (!snapshot) return;
    started.current = true;
    void run("Opening view", async signal => {
      const read = await rpc("describe", { id: view.seed }, snapshot, signal);
      const { item } = must(read, "this item");
      let work = start(item, layoutFor(view.layout));
      for (const step of view.steps) {
        const { pages, ...plan } = step;
        for (let i = 0; i < pages; i++) {
          const cursor = work.pages.get(keyFor(plan))?.next;
          if (i && !cursor) break;
          const page = await rpc("expand", { ...plan, cursor }, snapshot, signal);
          if (!page.data) break;
          work = append(work, plan, page);
        }
      }
      if (view.path) {
        const result = await rpc("path", view.path, snapshot, signal);
        if (result.data?.edges.length) work = include({ ...work, path: view.path }, result.data.edges);
      }
      if (view.evidence) {
        const read = await rpc("explain", { id: view.evidence }, snapshot, signal);
        if (read.data) work = include({ ...work, evidence: view.evidence }, read.data.proof.premises);
      }
      if (signal.aborted) return;
      setState(work);
      setHistory([]);
      setAhead([]);
      setFilters({});
      select(item.category === "entity" ? { tag: "node", node: item } : { tag: "term", term: item });
      showTable(view.table);
      setPanel("canvas");
    });
  }, [run, snapshot]);

  const openItem = useCallback((id: string) => {
    restore({ seed: id, steps: [], table: false, layout: "radial" });
  }, [restore]);
  useEffect(() => {
    if (session.start && snapshot && !started.current && catalog.last?.graphs.length) openItem(session.start);
  }, [session.start, snapshot, openItem, catalog.last]);

  function commit(work: Workspace) {
    if (state) setHistory(old => [...old.slice(-29), state]);
    setState(work);
    setAhead([]);
    notify("");
  }
  function travel(forward: boolean) {
    const source = forward ? ahead : history;
    const target = source.at(-1);
    if (!state || !target) return;
    if (forward) {
      setHistory([...history, state]); setAhead(ahead.slice(0, -1));
    } else {
      setHistory(history.slice(0, -1)); setAhead([...ahead, state]);
    }
    setState(target);
    select({ tag: "node", node: target.seed });
    notify("");
  }
  function inspect(next: Selection) {
    select(next); setPanel("inspect"); notify("");
  }
  function open(item: Item) {
    setModal(undefined);
    if (item.category !== "entity") return inspect({ tag: "term", term: item });
    if (state?.nodes.some(n => n.id === item.id)) return inspect({ tag: "node", node: item });
    started.current = true;
    controller.current?.abort(); setBusy("");
    commit(start(item, state?.layout));
    select({ tag: "node", node: item });
    setPanel("canvas");
  }
  function expand(group: Group) {
    if (!state || !selectedNode) return;
    const plan = planFor(selectedNode.id, group, filters);
    const cursor = state.pages.get(keyFor(plan))?.next;
    void run("Loading neighbours", async signal => {
      const page = await rpc("expand", { ...plan, cursor }, snapshot, signal);
      must(page, "neighbours");
      if (signal.aborted) return;
      const updated = append(state, plan, page);
      commit(updated);
      setPanel("canvas");
      if (!page.complete && page.reason !== "page") notify(whyIncomplete(page, "neighbours"));
    });
  }
  function path(input: Inputs["path"]) {
    if (!state) return;
    setModal(undefined);
    void run("Looking for a path", async signal => {
      const page = await rpc("path", input, snapshot, signal);
      const { edges } = must(page, "paths");
      if (signal.aborted) return;
      if (!edges.length) return notify(page.complete
        ? `No path found within ${input.depth} hops.` : whyIncomplete(page, "paths"));
      commit(include({ ...state, path: input }, edges));
      inspect({ tag: "edge", edge: edges[0] });
      setPanel("canvas");
      notify(page.complete ? `Found a path with ${edges.length} steps.` : whyIncomplete(page, "paths"));
    });
  }
  function reveal(evidence: string, premises: Fact[], target: Fact) {
    if (!state) return;
    const work = include({ ...state, evidence }, premises);
    commit(work);
    select(typeof target.object === "string" ? { tag: "node", node: target.subject } : { tag: "edge", edge: target });
    setPanel("canvas");
    showTable(false);
    notify("Original evidence selected on the graph.");
  }
  function move(id: string, position: Position) {
    if (state) commit({ ...state, positions: new Map(state.positions).set(id, position) });
  }

  const permitted = !!graphs.length && snapshot;
  const types = catalog.pages.flatMap(page => page.data?.types ?? []);
  const groups = relations.pages.flatMap(page => page.data?.groups ?? []);
  const selected = selection?.tag === "edge" ? selection.edge : undefined;
  const last = state?.steps.at(-1);
  const active = state && last && state.pages.get(keyFor(last));
  const sourceId = selected?.graph ?? selectedNode?.graph ?? state?.seed.graph;
  const activeGraph = graphs.find(g => g.id === sourceId) ?? graphs.find(g => g.role === "records") ?? graphs[0];
  const stale = catalog.last?.stale || graphs.some(g => Date.parse(g.staleAt) < Date.now());

  return <div className="pc-app" data-panel={panel}>
    <a className="pc-skip" href="#pc-workspace">Skip to workspace</a>
    <header className="pc-head">
      <Logo title={session.title}/>
      {activeGraph && <button className="pc-status" title={activeGraph.origin} onClick={() => setModal("catalog")}>
        <i className={stale ? "pc-stale" : ""}/>
        <b>{stale ? "Stale" : "Released"}</b> v{activeGraph.version} · {date(activeGraph.releasedAt)}
        <Icon name="chevron" size={13}/>
      </button>}
      <div className="pc-flex" />
      {permitted && <Tools session={session} facts={state?.edges ?? []} view={toView(state, table)} restore={restore} openItem={openItem} />}
      <Control icon={dark ? "sun" : "moon"} text={dark ? "Use light theme" : "Use dark theme"} action={() => setDark(!dark)} />
      <span className="pc-person">{session.name}</span>
      <Control icon="exit" text="Sign out" action={session.logout}/>
    </header>
    <nav className="pc-switch" aria-label="Workspace">
      <Control icon="search" text="Search" pressed={panel === "search"} action={() => setPanel("search")}>Search</Control>
      <Control icon="graph" text="Workspace" pressed={panel === "canvas"} action={() => setPanel("canvas")}>Workspace</Control>
      <Control icon="panel" text="Details" pressed={panel === "inspect"} action={() => setPanel("inspect")}>Details</Control>
    </nav>
    <div className="pc-layout">
      <Discover snapshot={permitted || undefined} graphs={graphs} types={types}
        filters={filters} setFilters={setFilters} category={category} setCategory={setCategory}
        open={open} selected={selectedNode?.id} catalog={() => setModal("catalog")} />
      <main id="pc-workspace" tabIndex={-1} aria-label="Workspace">
        <div className="pc-bar">
          <div className="pc-toggle">
            <Control icon="graph" text="Graph" action={() => showTable(false)} pressed={!table}>Graph</Control>
            <Control icon="table" text="Table" action={() => showTable(true)} pressed={table}>Table</Control>
          </div>
          <div className="pc-flex"/>
          <Control icon="path" text="Find a path" action={() => setModal("path")} disabled={!state || !!busy}>
            <span>Path</span>
          </Control>
          {!table && <select aria-label="Layout" value={state?.layout ?? "radial"} disabled={!state || !!busy}
            onChange={event => state && commit({ ...state, layout: layoutFor(event.target.value), positions: new Map() })}>
            <option value="radial">Radial</option><option value="layers">Layers</option><option value="grid">Grid</option>
          </select>}
          <Control icon="undo" text="Undo" action={() => travel(false)} disabled={!history.length || !!busy} />
          <Control icon="redo" text="Redo" action={() => travel(true)} disabled={!ahead.length || !!busy} />
        </div>
        {!permitted && <Pager series={catalog} noun="the catalog" />}
        {!state && !busy && !catalog.loading && <div className="pc-empty">
          <Icon name="graph" size={48} /><h1>{permitted ? "Explore a record" : "No results"}</h1>
          <p>Choose an item from search to see its connections.</p>
        </div>}
        {state && (table
          ? <FactsTable work={state} inspect={inspect} graphs={graphs} selection={selection} />
          : <Drawing work={state} inspect={inspect} selection={selection} move={move} dark={dark}
              groups={selectedNode?.id === state.seed.id ? groups : []} expand={expand} busy={!!busy}/>)}
        {state && <footer className="pc-foot">
          <span>{state.nodes.length} nodes · {state.edges.length} links</span>
          {active?.incomplete && <button onClick={() => {
            const node = state.nodes.find(n => n.id === active.plan.id);
            if (node) inspect({ tag: "node", node });
          }}>Showing {active.shown} of {active.total ?? "more"} · View details</button>}
          {selected && <span className="pc-foot-selection">{selected.kind} · {selected.predicate.label}</span>}
        </footer>}
      </main>
      <Inspector work={state} selection={selection} filters={filters} graphs={graphs} snapshot={snapshot}
        relations={relations} groups={groups} busy={!!busy} inspect={inspect}
        expand={expand} reveal={reveal} open={open} />
    </div>
    <div role="status" className="pc-toast">
      {busy || message}
      {(busy || message) && <Control icon="close" text={busy ? "Cancel" : "Dismiss"} action={() => {
        if (busy) { controller.current?.abort(); setBusy(""); }
        notify("");
      }} />}
    </div>
    {modal === "catalog" && <GraphCatalog catalog={catalog} close={() => setModal(undefined)} />}
    {modal === "path" && state && <PathDialog work={state} from={selectedNode ?? state.seed} run={path}
      snapshot={snapshot} close={() => setModal(undefined)} />}
  </div>;
}
