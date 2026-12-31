import { useMemo, useState } from "react";
import type { Item } from "../contract/explorer";
import { legendOf } from "./canvas";
import { useData } from "./data";
import { useExplorer } from "./explorer";
import { Button, Icon, Mark } from "./parts";
import { number, plural } from "./words";
import { contents } from "./workspace";

/** More records than this in one class are easier to read in the table. */
const LISTED = 60;
/** With no more records than this, their names are there without a click. */
const FEW = 14;
export const classKey = (item: Item) => "class " + (item.type ?? item.category);

/** What is on the graph, by class: its key and its list in one. An eye beside each entry hides and shows it. */
export function Contents({ dark, off, toggle }: { dark: boolean; off: ReadonlySet<string>; toggle: (key: string) => void }) {
  const { work, selection, show, shown, setShown } = useExplorer();
  const { lookOf, apart } = useData();
  const drawn = contents(work!);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const classes = useMemo(() => {
    const groups = new Map<string, Item[]>();
    for (const item of drawn.items) groups.set(classKey(item), [...groups.get(classKey(item)) ?? [], item]);
    return [...groups].sort(([, a], [, b]) => b.length - a.length);
  }, [drawn]);
  const lines = useMemo(() => [...legendOf(drawn).values()].map(line => ({ ...line, count: drawn.facts.filter(({ kind, predicate }) => line.key === `${kind} ${predicate.id}`).length })), [drawn]);
  const fold = (key: string) => setOpen(old => { const next = new Set(old); if (!next.delete(key)) next.add(key); return next; });
  // Hiding is about the drawing. The table and the map always have everything.
  const eye = (key: string, name: string) => shown === "graph" && <Button icon={off.has(key) ? "hide" : "eye"} label={`${off.has(key) ? "Show" : "Hide"} ${name}`} hideLabel kind="quiet" pressed={off.has(key)} onClick={() => toggle(key)}/>;
  return <div className="contents-list">
    <header><h2>On the graph</h2><p className="on-graph">{plural(drawn.items.length, "record")}, {plural(drawn.facts.length, "link")}</p></header>
    <ul>{classes.map(([key, items]) => {
      const [first] = items, name = first.typeLabel, source = first.type && apart({ ...first, id: first.type, label: name }), isOpen = open.has(key) !== drawn.items.length <= FEW;
      return <li key={key} className={off.has(key) ? "off" : undefined}>
        <div className="entry"><button type="button" aria-expanded={isOpen} onClick={() => fold(key)}><Icon name={isOpen ? "unfolded" : "right"} size={14}/>
          <Mark look={lookOf(first)} size={24}/><span>{name}{source && <small>{source}</small>}</span><b>{number(items.length)}</b></button>{eye(key, name)}</div>
        {isOpen && <ul>{items.slice(0, LISTED).map(item => <li key={item.id}><button type="button" className="record" aria-current={selection?.kind === "item" && selection.item.id === item.id || undefined}
          onClick={() => show({ kind: "item", item })}>{item.label}</button></li>)}
          {items.length > LISTED && <li><Button label={`All ${number(items.length)} in the table`} kind="text" onClick={() => setShown("table")}/></li>}</ul>}
      </li>;
    })}</ul>
    {lines.length > 0 && <><h3>Links</h3><ul>{lines.map(({ key, predicate, kind, colors, count }) => <li key={key} className={off.has(key) ? "off" : undefined}>
      <div className="entry"><button type="button" onClick={() => show({ kind: "item", item: predicate })} title={`What ${predicate.label} means`}><span className={`key-line ${kind.toLowerCase()}`} style={{ borderColor: colors[dark ? 1 : 0] }}/>
        <span>{predicate.label}{kind === "Calculated" && <small>Calculated</small>}</span><b>{number(count)}</b></button>{eye(key, predicate.label)}</div></li>)}</ul></>}
  </div>;
}
