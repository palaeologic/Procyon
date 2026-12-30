import { useEffect, useRef, useState } from "react";
import type { Category, Item } from "../contract/explorer";
import { useAnswer, useData } from "./data";
import { useExplorer } from "./explorer";
import { Button, ItemRow, ListState } from "./parts";
import { number, plural } from "./words";

export interface SearchState { text: string; type?: string; origin?: string; category?: Category }

/** One box for records, classes, relationships and rules. The counts beside each class narrow the list in one step. */
export function Search({ state, change, focusRequest }: {
  state: SearchState; change: (next: Partial<SearchState>) => void; focusRequest: number;
}) {
  const { graphs, lookOf } = useData();
  const { selection, openItem } = useExplorer();
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const { text, type, origin, category } = state;
  const found = useAnswer("search", { text, type, origin, category }, text ? 180 : 0);
  // The last good list stays while the next one loads, so the panel doesn't flicker as someone types.
  const kept = useRef(found);
  if (found.last?.data) kept.current = found;
  const shown = found.last?.data || found.failed || found.last ? found : kept.current;
  const items = shown.all.flatMap(page => page.data?.items ?? []);
  const also = Object.assign({}, ...shown.all.map(page => page.data?.also)) as Record<string, string>;
  const types = shown.last?.data?.types ?? [];
  const chosen = types.find(({ item }) => item.id === type);
  const filters = Number(!!origin) + Number(!!category);

  useEffect(() => { list.current?.scrollTo(0, 0); }, [text, type, origin, category]);
  useEffect(() => { if (focusRequest) input.current?.focus(); }, [focusRequest]);

  return <aside className="search" aria-label="Search">
    <div className="search-top">
      <div className="search-box">
        <input ref={input} type="search" aria-label="Search records, classes and relationships" value={text} maxLength={96} autoComplete="off" spellCheck={false}
          placeholder="Search" onChange={event => change({ text: event.target.value })}/>
      </div>
      <Button icon="filter" label={filters ? `Filters: ${filters}` : "Filters"} hideLabel={!filters} kind="quiet" pressed={open} onClick={() => setOpen(!open)}/>
    </div>
    {open && <div className="search-filters">
      <label>Kind of result<select value={category ?? ""} onChange={event => change({ category: (event.target.value || undefined) as Category | undefined })}>
        <option value="">Everything</option><option value="entity">Records</option><option value="class">Classes</option>
        <option value="relationship">Relationships</option><option value="rule">Rules</option>
      </select></label>
      <label>Source<select value={origin ?? ""} onChange={event => change({ origin: event.target.value || undefined })}>
        <option value="">Every source</option>
        {[...new Set(graphs.filter(graph => graph.role !== "conclusions").map(graph => graph.origin))].map(name => <option key={name}>{name}</option>)}
      </select></label>
      {filters > 0 && <Button label="Clear filters" onClick={() => change({ origin: undefined, category: undefined })}/>}
    </div>}
    {(types.length > 1 || type) && <div className="chips" role="group" aria-label="Narrow to one class">
      {type && !chosen && <button type="button" aria-pressed onClick={() => change({ type: undefined })}>All classes</button>}
      {types.map(({ item, count }) => <button key={item.id} type="button" aria-pressed={item.id === type} onClick={() => change({ type: item.id === type ? undefined : item.id })}>
        {item.label} <small>{number(count)}</small></button>)}
    </div>}
    <div className="search-list" ref={list}>
      <p className="count" role="status">{shown.last?.data && (shown.last.total ? plural(shown.last.total, "result") : items.length ? "Results found"
        : graphs.length ? "Nothing found. Check the spelling, or try part of the name." : "There is nothing to search yet.")}</p>
      {items.map((item: Item) => <ItemRow key={item.id} item={item} lookOf={lookOf} detail={also[item.id] && ` · also called ${also[item.id]}`} onClick={() => openItem(item)}
        current={selection?.kind === "item" && selection.item.id === item.id}/>)}
      <ListState pages={found} what="results"/>
    </div>
  </aside>;
}
