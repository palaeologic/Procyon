import { useEffect, useRef, type Ref } from "react";
import type { Item } from "../contract/explorer";
import { useAnswer, useData } from "./data";
import { useExplorer } from "./explorer";
import { Button, Icon, ItemRow, ListState, Mark } from "./parts";
import { fold } from "./question";
import { ELSEWHERE, number, plural } from "./words";

/** What someone is looking for. Nothing is looked for until one of these is set. */
export interface SearchState { text: string; type?: string; origin?: string }
export const isLooking = ({ text, type, origin }: SearchState) => !!(text.trim() || type || origin);
type Change = (next: Partial<SearchState>) => void;

/** One field for records, with everything that narrows it down inside, so nobody can forget what is switched on. */
export function SearchBar({ state: { text, type, origin }, change, input, hint = "Search by name or code" }: { state: SearchState; change: Change; input?: Ref<HTMLInputElement>; hint?: string }) {
  const { types, origins } = useData();
  const inOrigins = (id: string) => origins.filter(({ classes }) => classes.some(({ item }) => item.id === id)).length;
  // A class that several sources have is there once for each of them, and once for all.
  const groups = [
    ...origins.map(({ name, classes }, i) => ({ name, options: classes.map(({ item, count }) => ({ item, count, value: inOrigins(item.id) > 1 ? `${item.id} ${i}` : item.id })) })),
    { name: ELSEWHERE.several, options: types.filter(({ item }) => inOrigins(item.id) > 1).map(one => ({ ...one, value: one.item.id })) },
    { name: ELSEWHERE.others, options: types.filter(({ item }) => !inOrigins(item.id)).map(one => ({ ...one, value: one.item.id })) },
  ].filter(({ options }) => options.length);
  const choose = (value: string) => {
    const [id, place] = value.split(" "), origin = place ? origins[Number(place)].name : undefined;
    // A source that only came with the class goes with it too.
    change({ type: id || undefined, ...(id || type && inOrigins(type) > 1 ? { origin } : {}) });
  };
  const list = (options: typeof groups[number]["options"]) => options.map(({ item, count, value }) => <option key={value} value={value}>{item.label} ({number(count)})</option>);
  return <div className="search-bar" role="search">
    <select aria-label="Class to look in" value={!type ? "" : origin && inOrigins(type) > 1 ? `${type} ${origins.findIndex(({ name }) => name === origin)}` : type} className={type ? "on" : undefined} onChange={event => choose(event.target.value)}>
      <option value="">All classes</option>
      {groups.length > 1 ? groups.map(({ name, options }) => <optgroup key={name} label={name}>{list(options)}</optgroup>) : groups.flatMap(({ options }) => list(options))}
    </select>
    <Icon name="search"/>
    <input ref={input} type="search" aria-label="Search records" placeholder={hint} value={text} maxLength={96} autoComplete="off" spellCheck={false}
      onChange={event => change({ text: event.target.value })}/>
    {origins.length > 1 && <select aria-label="Source" value={origin ?? ""} className={origin ? "source-filter on" : "source-filter"} onChange={event => change({ origin: event.target.value || undefined })}>
      <option value="">All sources</option>{origins.map(({ name }) => <option key={name}>{name}</option>)}</select>}
  </div>;
}

/** Records that fit, or what to change when none does. */
export function Results({ state: { text, type, origin }, change, define }: { state: SearchState; change: Change; define: () => void }) {
  const { types, lookOf, apart, graphs, origins } = useData();
  const { selection, openItem } = useExplorer();
  const top = useRef<HTMLDivElement>(null);
  const found = useAnswer("search", { text, type, origin, category: "entity" }, text ? 180 : 0);
  // The last good list stays while the next one loads, so nothing flickers as someone types.
  const kept = useRef(found);
  if (found.last?.data) kept.current = found;
  const shown = found.last?.data || found.failed || found.last ? found : kept.current;
  const items = shown.all.flatMap(page => page.data?.items ?? []);
  const also = Object.assign({}, ...shown.all.map(page => page.data?.also)) as Record<string, string>;
  const chosen = types.find(({ item }) => item.id === type)?.item, words = fold(text.trim());
  // Someone who types the name of a class probably wants its records.
  const named = words && !type ? types.filter(({ item }) => fold(item.label).includes(words)).slice(0, 3) : [];
  useEffect(() => { top.current?.closest(".scrolls")?.scrollTo(0, 0); }, [text, type, origin]);

  return <div className="results" ref={top}>
    <div className="count"><p role="status">{shown.last?.data && (shown.last.total ? plural(shown.last.total, "record") : items.length ? "Records found" : "Nothing found")}</p>
      <Button label="Clear search" kind="text" onClick={() => change({ text: "", type: undefined, origin: undefined })}/></div>
    {named.length > 0 && <div className="named-classes" role="group" aria-label="Classes with this name">{named.map(({ item, count }) =>
      <button key={item.id} type="button" onClick={() => change({ text: "", type: item.id })}><Mark look={lookOf({ ...item, category: "entity", type: item.id })} size={24}/>
        <span>All {plural(count, "record")} of <b>{item.label}</b>{apart(item) && <small> {apart(item)}</small>}</span></button>)}</div>}
    {items.map((item: Item) => <ItemRow key={item.id} item={item} lookOf={lookOf} detail={also[item.id] && ` · also called ${also[item.id]}`} onClick={() => openItem(item)}
      aside={origins.length > 1 && !origin && graphs.find(({ id }) => id === item.graph)?.origin} current={selection?.kind === "item" && selection.item.id === item.id}/>)}
    {shown.last?.data && !items.length && <div className="nothing">
      <p>{!graphs.length ? "There is nothing to search yet." : `No ${chosen ? `“${chosen.label}”` : "record"} ${words ? `is called “${text.trim()}”` : "is here"}${origin ? ` in ${origin}` : ""}.`}{!chosen && !origin && words && " Check the spelling, or try a part of the name."}</p>
      {chosen && words && <Button label="Search all classes" onClick={() => change({ type: undefined })}/>}
      {origin && <Button label="Search all sources" onClick={() => change({ origin: undefined })}/>}
      {words && !chosen && !origin && <Button icon="book" label="Look in the definitions" onClick={define}/>}
    </div>}
    <ListState pages={found} what="records"/>
  </div>;
}
