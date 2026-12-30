import { useState } from "react";
import { LIMITS, type Fact, type Item } from "../contract/explorer";
import { useData } from "./data";
import { ShowMany } from "./details";
import { useExplorer } from "./explorer";
import { Button, KindTag, Mark } from "./parts";
import { from, number, plural } from "./words";
import { contents, keyOf, nameOf, type Expansion } from "./workspace";

type Column = "from" | "relationship" | "to" | "kind" | "source";
const COLUMNS: [Column, string][] = [["from", "From"], ["relationship", "Relationship"], ["to", "To"], ["kind", "Kind"], ["source", "Source"]];
const order = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

/** The same records and links as the graph, for reading, sorting and for people who don't use the graph. */
export function Table() {
  const { work, selection, show, expand, busy } = useExplorer();
  const { graphs, lookOf } = useData();
  const [{ column, down }, sort] = useState<{ column?: Column; down: boolean }>({ down: false });
  const { items, facts, more } = contents(work!);
  const text = (fact: Fact, which: Column) => ({
    from: fact.subject.label, relationship: fact.predicate.label, to: nameOf(fact.object), kind: fact.kind, source: from(graphs, fact.graph),
  })[which];
  const rows = column ? [...facts].sort((a, b) => order.compare(text(a, column), text(b, column)) * (down ? -1 : 1)) : facts;
  const chosen = !selection || selection.kind === "item" ? [] : selection.kind === "path" ? selection.facts.map(({ id }) => id) : [selection.fact.id];
  const link = (item: Item) => <button type="button" className="cell" onClick={() => show({ kind: "item", item })}>{item.label}</button>;
  const name = ({ plan, facts }: Expansion) => facts[0]?.predicate.label ?? plan.predicate;
  return <div className="table-view" role="region" aria-label="Records and links on the graph" tabIndex={0}>
    {more.map(({ expansion, left = Infinity }) => <p key={keyOf(expansion.plan)} className="partial">
      <span>{name(expansion)}: showing {number(expansion.shown)}{expansion.total !== undefined && ` of ${number(expansion.total)}`}</span>
      <Button label={`Show ${plural(Math.min(left, LIMITS.page), "more", "more")}`} disabled={!!busy} onClick={() => void expand(expansion.plan)}/>
      {left > LIMITS.page && <ShowMany plan={expansion.plan} left={left} kind="plain"/>}
    </p>)}
    <table>
      <caption>{plural(facts.length, "link")}</caption>
      <thead><tr>{COLUMNS.map(([key, title]) => <th key={key} scope="col" aria-sort={column !== key ? undefined : down ? "descending" : "ascending"}>
        <button type="button" onClick={() => sort({ column: key, down: column === key && !down })}>{title}<span aria-hidden="true">{column !== key ? "" : down ? " ↓" : " ↑"}</span></button>
      </th>)}</tr></thead>
      <tbody>{rows.map(fact => <tr key={fact.id} aria-current={chosen.includes(fact.id) || undefined}>
        <td>{link(fact.subject)}</td>
        <td><button type="button" className="cell" onClick={() => show({ kind: "fact", fact })}>{fact.predicate.label}</button></td>
        <td>{link(fact.object as Item)}</td>
        <td><KindTag kind={fact.kind}/>{fact.kind === "Calculated" && <button type="button" className="cell why" onClick={() => show({ kind: "why", fact })}>Why?</button>}</td>
        <td>{from(graphs, fact.graph)}</td>
      </tr>)}</tbody>
    </table>
    <table>
      <caption>{plural(items.length, "record")}</caption>
      <thead><tr><th scope="col">Name</th><th scope="col">Class</th><th scope="col">Source</th></tr></thead>
      <tbody>{items.map(item => <tr key={item.id} aria-current={selection?.kind === "item" && selection.item.id === item.id || undefined}>
        <td><span className="named"><Mark look={lookOf(item)} size={24}/>{link(item)}</span></td><td>{item.typeLabel}</td><td>{from(graphs, item.graph)}</td>
      </tr>)}</tbody>
    </table>
  </div>;
}
