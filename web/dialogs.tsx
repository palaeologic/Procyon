import { useState } from "react";
import { LIMITS, type Item } from "../contract/explorer";
import { RecordPicker } from "./builder";
import { useData } from "./data";
import { ChangeList } from "./details";
import { useExplorer } from "./explorer";
import { Button, Dialog, KindTag, ListState } from "./parts";
import { moment, number, plural } from "./words";

const ROLES = { records: "Records", ontology: "Definitions", conclusions: "Calculated from records and definitions" };

/** Every source behind this reader's data: where it comes from, which version it is and how fresh. */
export function AboutData({ close }: { close: () => void }) {
  const { entries, catalog, can, session } = useData();
  const [changes, setChanges] = useState(false);
  return <Dialog title="About this data" onClose={close} wide>
    {!entries.length && catalog.last?.data && <p>There is no data you can see.</p>}
    {entries.map(({ graph, contents }) => <section key={graph.id} className="graph-entry">
      <header><h3>{graph.origin}</h3><KindTag kind={graph.kind}/><span className={graph.stale || graph.missing ? "fresh stale" : "fresh"}>{graph.live ? graph.missing ? "No answer" : "Live" : graph.stale ? "Out of date" : "Up to date"}</span></header>
      {graph.live ? <p>{graph.missing ? "This database doesn't answer at the moment, so its records are missing everywhere." : "Read from the database for each question. Nothing here has been checked or released, and it can change at any time. The numbers may be a minute old."}</p>
        : <p>{ROLES[graph.role]}. Version {graph.version}{graph.facts !== undefined && `, ${plural(graph.facts, "statement")}`}.</p>}
      {contents.length > 0 && <p className="contents">{contents.map(({ item, count }) => <span key={item.id}>{item.label} {number(count)}</span>)}</p>}
      {!graph.live && <dl className="versions"><div><dt>Read from the source</dt><dd>{moment(graph.sourceAt)}</dd></div><div><dt>Released</dt><dd>{moment(graph.releasedAt)}</dd></div>
        {session.mode !== "local" && <div><dt>{graph.stale ? "Was due by" : "Next version due by"}</dt><dd>{moment(graph.staleAt)}</dd></div>}</dl>}
      {graph.stale && <p className="note uncertain"><span>A newer version is late. This is the last one that passed every check.</span></p>}
    </section>)}
    <ListState pages={catalog} what="sources"/>
    {can("history") && entries.some(({ graph }) => !graph.live) && <details className="changes" onToggle={event => setChanges(event.currentTarget.open)}><summary>What changed since the last versions</summary>{changes && <ChangeList/>}</details>}
  </Dialog>;
}

/** Asks how two records are connected. */
export function PathDialog({ from, close }: { from: Item; close: () => void }) {
  const { findPath } = useExplorer();
  const [start, setStart] = useState<Item | undefined>(from);
  const [end, setEnd] = useState<Item>();
  const [hops, setHops] = useState<number>(LIMITS.hops);
  const [recordedOnly, setRecordedOnly] = useState(false);
  const chosen = (item: Item, clear: () => void) => <p className="picked"><b>{item.label}</b> <small>{item.typeLabel}</small><Button label="Change" kind="text" onClick={clear}/></p>;
  return <Dialog title="How are two records connected?" onClose={close}>
    <p>Finds the shortest chain of links between them, in either direction.</p>
    <h3>From</h3>{start ? chosen(start, () => setStart(undefined)) : <RecordPicker label="First record" onPick={setStart}/>}
    <h3>To</h3>{end ? chosen(end, () => setEnd(undefined)) : <RecordPicker label="Second record" onPick={setEnd}/>}
    <div className="fields"><label>At most<select value={hops} onChange={event => setHops(Number(event.target.value))}>
      {Array.from({ length: LIMITS.hops }, (_, i) => <option key={i} value={i + 1}>{plural(i + 1, "link")}</option>)}</select></label>
      <label className="check"><input type="checkbox" checked={recordedOnly} onChange={event => setRecordedOnly(event.target.checked)}/> Original links only</label></div>
    <Button kind="main" icon="path" label="Find the path" disabled={!start || !end || start.id === end.id} onClick={() => {
      close();
      void findPath({ from: start!.id, to: end!.id, hops, ...(recordedOnly ? { kind: "Original" as const } : {}) });
    }}/>
  </Dialog>;
}
