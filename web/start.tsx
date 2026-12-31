import { useEffect, useState, type RefObject } from "react";
import { useAnswer, useData, type Origin } from "./data";
import { useExplorer } from "./explorer";
import { Button, Icon, ListState, Mark, type IconName } from "./parts";
import { isLooking, Results, SearchBar, type SearchState } from "./search";
import { number } from "./words";

/** Opens another section, and looks for a text there. */
export type Go = (place: "ask" | "definitions" | "saved", text?: string) => void;

/** The first page: one field to search in, and below it either the classes to start from or what was found. */
export function Start({ search, change, go, input }: { search: SearchState; change: (next: Partial<SearchState>) => void; go: Go; input: RefObject<HTMLInputElement | null> }) {
  const { graphs, origins, types, catalog } = useData();
  const { canUndo, undo } = useExplorer();
  // On a phone the keyboard would cover half of the page.
  useEffect(() => { if (matchMedia("(pointer: fine)").matches) input.current?.focus({ preventScroll: true }); }, [input]);
  if (catalog.last?.data && !graphs.length) {
    return <main className="start" id="main"><h1>There is nothing here for you yet</h1><p className="lead">You are signed in, but there is no data you can see. If you expected some, ask the person who manages access.</p></main>;
  }
  return <main className="start" id="main">
    {canUndo && <p className="return"><Button icon="back" label="Back to your graph" kind="text" onClick={undo}/></p>}
    <h1>What are you looking for?</h1>
    <SearchBar state={search} change={change} input={input}/>
    {isLooking(search) ? <Results state={search} change={change} define={() => go("definitions", search.text)}/> : <>
      {!catalog.last?.data && <ListState pages={catalog} what="your data"/>}
      {types.length > 0 && <p className="lead">Or start with a class of records:</p>}
      {origins.map(origin => <Classes key={origin.name} origin={origin} alone={origins.length === 1} browse={(type, origin) => change({ type, origin })}/>)}
      <WaysIn go={go}/>
    </>}
  </main>;
}

/** Classes of one source before someone asks for all of them. With the button, they fill two rows. */
const FIRST = 7;
function Classes({ origin: { name, classes }, alone, browse }: { origin: Origin; alone: boolean; browse: (type: string, origin?: string) => void }) {
  const { lookOf, origins } = useData();
  const [all, setAll] = useState(false);
  // One more takes no more room than the button that would show it.
  const few = all || classes.length <= FIRST + 1 ? classes : classes.slice(0, FIRST);
  const elsewhere = (id: string) => origins.some(other => other.name !== name && other.classes.some(({ item }) => item.id === id));
  return <section className="origin" aria-label={name}>
    {!alone && <h2>{name}</h2>}
    <div className="classes">{few.map(({ item, count }) => <button key={item.id} type="button" title={item.description} onClick={() => browse(item.id, elsewhere(item.id) ? name : undefined)}>
      <Mark look={lookOf({ ...item, category: "entity", type: item.id })} size={30}/><b>{item.label}</b><small>{number(count)}<span className="unseen"> records</span></small></button>)}
      {few.length < classes.length && <button type="button" className="more" onClick={() => setAll(true)}>Show all {number(classes.length)} classes</button>}</div>
  </section>;
}

/** Other ways to begin, for someone who has no name to search for. */
function WaysIn({ go }: { go: Go }) {
  const { session, can, types, graphs } = useData();
  const { openView } = useExplorer();
  const example = useAnswer("describe", session.start ? { id: session.start, limit: 1 } : undefined).last?.data?.item;
  const way = (icon: IconName, title: string, text: string, onClick: () => void) => <button type="button" onClick={onClick}><Icon name={icon} size={20}/><span><b>{title}</b><small>{text}</small></span></button>;
  if (!graphs.length) return null;
  return <section className="ways-in" aria-label="Other ways to begin">
    {example && way("explore", `Try ${example.label}`, "Open an example and follow its links.", () => void openView({ v: 1, seed: example.id, steps: [], layout: "radial", table: false }))}
    {types.length > 0 && way("ask", "Ask a question", "Find and count records by how they are linked.", () => go("ask"))}
    {way("book", "Read the definitions", "See what the classes and links mean.", () => go("definitions"))}
    {can("save") && way("saved", "Open a saved view", "Pick up where you left off.", () => go("saved"))}
  </section>;
}
