import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Category, Filters, Graph, Inputs, Item, Op } from "../contract";
import type { Workspace } from "./model";
import { usePages, type Pages } from "./usePages";
import { Badge, Control, date, Icon, ItemLine, whyIncomplete } from "./ui";

export function Pager<K extends Op>({ series, noun }: { series: Pages<K>; noun: string }) {
  const { last, loading, failed, pages } = series;
  const shown = pages.reduce((n, p) => n + p.returned, 0);
  return <div className="pc-pager" role="status">
    {loading ? `Loading ${noun}…` : failed || last && !last.data
      ? <><span>{last ? whyIncomplete(last, noun) : `Could not load ${noun}.`}</span>
          {last?.reason !== "not-found" && <button onClick={series.retry}>Try again</button>}</>
      : last && !last.complete && <>
          <span>{last.reason === "page" && last.total != null
            ? `Showing ${shown} of ${last.total}` : whyIncomplete(last, noun)}</span>
          {last.next && <button onClick={series.next}>Show more</button>}
        </>}
  </div>;
}

function SearchBox({ value, change, hint }: { value: string; change: (text: string) => void; hint: string }) {
  return <label className="pc-field">
    <Icon name="search" size={18} />
    <input type="search" value={value} onChange={event => change(event.target.value)} autoComplete="off"
      maxLength={96} aria-label={hint} placeholder={hint} spellCheck={false} />
  </label>;
}

export function Discover({ snapshot, graphs, types, filters, setFilters, category, setCategory, open, selected, catalog }: {
  snapshot?: string; graphs: Graph[]; types: Item[]; filters: Filters; setFilters: (next: Filters) => void;
  category?: Category; setCategory: (next?: Category) => void; open: (item: Item) => void;
  selected?: string; catalog: () => void;
}) {
  const [text, setText] = useState("");
  const [visible, setVisible] = useState(false);
  const items = usePages("search", snapshot ? { text, ...filters, category } : undefined, snapshot, 280);
  const origins = new Set(graphs.map(graph => graph.origin));
  const results = items.pages.flatMap(page => page.data?.items ?? []);
  const active = Number(!!filters.origin) + Number(!!filters.type) + Number(!!category);
  const resultsRef = useRef<HTMLDivElement>(null);
  useEffect(() => { resultsRef.current?.scrollTo(0, 0); }, [text, filters, category]);
  return <aside aria-label="Search" className="pc-search">
    <div className="pc-search-head">
      <div className="pc-row">
        <h2>Search</h2>
        <Control icon="filter" text="Filters" pressed={visible} action={() => setVisible(!visible)}>
          Filters{active ? " · " + active : ""}
        </Control>
      </div>
      <SearchBox value={text} change={setText} hint="Search names or IDs"/>
      {visible && <section className="pc-filters" aria-label="Search filters">
        <label>Category
          <select value={category ?? ""} onChange={e => setCategory((e.target.value || undefined) as Category | undefined)}>
            <option value="">All categories</option><option value="entity">Entities</option>
            <option value="class">Classes</option><option value="relationship">Relationships</option>
            <option value="rule">Rules</option>
          </select>
        </label>
        <label>Type
          <select value={filters.type ?? ""} onChange={e => setFilters({ ...filters, type: e.target.value || undefined })}>
            <option value="">All types</option>{types.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        </label>
        <label>Origin
          <select value={filters.origin ?? ""} onChange={e => setFilters({ ...filters, origin: e.target.value || undefined })}>
            <option value="">All origins</option>{Array.from(origins, name => <option key={name}>{name}</option>)}
          </select>
        </label>
        <small>Type and origin also filter the next expansion.</small>
        {!!active && <button onClick={() => { setFilters({}); setCategory(); }}>Clear filters</button>}
      </section>}
    </div>
    <div className="pc-list" ref={resultsRef}>
      <div className="pc-suptitle" role="status">{items.loading && !results.length ? "Searching…"
        : `${items.last?.total ?? results.length} results`}</div>
      {results.map(item => <ItemLine item={item} key={item.id} selected={selected === item.id} onClick={() => open(item)}/>)}
      {!results.length && !items.loading && !items.failed && <p className="pc-note">No matches found.</p>}
      <Pager series={items} noun="results"/>
    </div>
    <button className="pc-catalog" onClick={catalog}><Icon name="catalog"/> Graph catalog
      <span>{graphs.length}</span><Icon name="chevron" size={14}/></button>
  </aside>;
}

function Modal({ title, children, close }: { title: string; children: ReactNode; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = ref.current!;
    element.showModal();
    return () => element.close();
  }, []);
  return <dialog className="pc-dialog" ref={ref} aria-label={title} onCancel={close}>
    <div className="pc-row">
      <h2>{title}</h2><Control icon="close" text="Close" action={close}/>
    </div>
    {children}
  </dialog>;
}

export function GraphCatalog({ catalog, close }: { catalog: Pages<"catalog">; close: () => void }) {
  return <Modal title="Graph catalog" close={close}>
    {!catalog.last?.graphs.length && <p>No results.</p>}
    {catalog.pages.flatMap(p => p.data?.entries ?? []).map(graph => {
      const stale = Date.parse(graph.staleAt) < Date.now();
      return <section className="pc-catalog-row" key={graph.id}>
        <div className="pc-row"><h3>{graph.origin} · v{graph.version}</h3><Badge kind={graph.kind}/></div>
        <p>{graph.count} facts · {graph.role} · <b>{stale ? "Stale" : "Current"}</b></p>
        <small>Source snapshot {date(graph.sourceAt)}<br/>Released {date(graph.releasedAt)}</small>
      </section>;
    })}
    <Pager series={catalog} noun="graphs" />
  </Modal>;
}

export function PathDialog({ work, from, snapshot, run, close }: {
  work: Workspace; from: Item; snapshot?: string; run: (input: Inputs["path"]) => void; close: () => void;
}) {
  const [query, setQuery] = useState("");
  const [start, setStart] = useState(from.id);
  const [end, setEnd] = useState<Item>();
  const [depth, setDepth] = useState(4);
  const search = usePages("search", { text: query, category: "entity", limit: 10 }, snapshot, 220);
  return <Modal title="Find a shortest path" close={close}>
    <p>Follow connections in either direction. Arrows retain their recorded direction.</p>
    <label className="pc-block">Start at
      <select value={start} onChange={e => setStart(e.target.value)}>
        {work.nodes.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
      </select>
    </label>
    <SearchBox value={query} change={text => { setQuery(text); setEnd(undefined); }} hint="Search for a destination"/>
    {end ? <div className="pc-row"><strong>{end.label}</strong><button onClick={() => setEnd(undefined)}>Change</button></div>
      : <div className="pc-matches">{search.pages.flatMap(p => p.data?.items ?? []).filter(i => i.id !== start)
        .map(item => <ItemLine item={item} key={item.id} onClick={() => setEnd(item)}/>)}
        {search.last?.total === 0 && <p>No matches found.</p>}
        <Pager series={search} noun="destinations"/>
      </div>}
    <div className="pc-row">
      <label>Max. hops <select value={depth} onChange={e => setDepth(Number(e.target.value))}>
        {[1,2,3,4].map(n => <option key={n}>{n}</option>)}</select></label>
      <button className="pc-primary" disabled={!end || start === end.id}
        onClick={() => end && run({ from: start, to: end.id, depth })}>Show path</button>
    </div>
  </Modal>;
}
