import { useId, useRef, useState } from "react";
import { LIMITS, type Condition, type Item, type LinkCondition, type ValueCondition } from "../contract/explorer";
import { useAnswer, useData } from "./data";
import { Button, ItemRow, ListState } from "./parts";
import { attributes, farClass, isLink, options, VALUE_TESTS, type Question, type Schema } from "./question";

/** How many conditions a question has, nested ones included. */
export const size = (where: Condition[]): number => where.reduce((sum, one) => sum + 1 + (isLink(one) ? size(one.where ?? []) : 0), 0);

interface Props { schema: Schema; where: Condition[]; type?: string; depth: number; room: number; names: Map<string, string>; change: (where: Condition[]) => void }

/** Conditions on one kind of record. A link condition can hold more conditions, on the records it leads to. */
export function Conditions({ schema, where, type, depth, room, names, change }: Props) {
  const links = options(schema, type);
  const values = attributes(schema, type);
  const replace = (place: number, next?: Condition) => change(where.flatMap((one, i) => i !== place ? [one] : next ? [next] : []));
  return <div className="conditions">
    {where.map((condition, i) => <div className="condition" key={i}>
      {isLink(condition) ? <LinkRow {...{ schema, condition, links, depth, room, names }} change={next => replace(i, next)}/>
        : <ValueRow condition={condition} values={values} change={next => replace(i, next)}/>}
      <Button icon="close" label="Remove this condition" hideLabel kind="quiet" onClick={() => replace(i)}/>
    </div>)}
    {room > 0 && <div className="row">
      {links.length > 0 && <Button icon="add" label={depth ? "And a link of theirs" : "Add a link"} kind="text" onClick={() => {
        const { term, direction } = links[0];
        change([...where, { predicate: term.item.id, direction }]);
      }}/>}
      {values.length > 0 && <Button icon="add" label={depth ? "And an attribute of theirs" : "Add an attribute"} kind="text"
        onClick={() => change([...where, { predicate: values[0].item.id, test: "present" }])}/>}
    </div>}
  </div>;
}

function LinkRow({ schema, condition, links, depth, room, names, change }: Omit<Props, "where" | "type" | "change"> & {
  condition: LinkCondition; links: ReturnType<typeof options>; change: (next: LinkCondition) => void;
}) {
  const { predicate, direction, count = 1, type, item, where = [] } = condition;
  const [picking, setPicking] = useState(false);
  const term = links.find(one => one.term.item.id === predicate && one.direction === direction)?.term;
  const far = type ?? (term && farClass(term, direction));
  const none = count === "none";
  return <div className="link-row">
    <div className="fields">
      <select aria-label="How many" value={none ? "none" : "some"} onChange={event => change({ ...condition, count: event.target.value === "none" ? "none" : 1 })}>
        <option value="some">at least</option><option value="none">no</option></select>
      {!none && <input aria-label="Number of records" type="number" min={1} max={1_000_000} value={count || ""}
        onChange={event => change({ ...condition, count: Math.min(Math.max(Math.floor(Number(event.target.value)), 1), 1_000_000) })}/>}
      <select aria-label="Link" value={direction + predicate} onChange={event => {
        const next = links.find(one => one.direction + one.term.item.id === event.target.value)!;
        change({ predicate: next.term.item.id, direction: next.direction, count });
      }}>{links.map(({ term, direction }) => <option key={direction + term.item.id} value={direction + term.item.id}>{term.item.label}{direction === "in" ? " (from another record)" : ""}</option>)}</select>
      <span>{direction === "out" ? "to" : "from"}</span>
      {item ? <span className="picked">{names.get(item)}<Button icon="close" label="Any record" hideLabel kind="quiet" onClick={() => change({ ...condition, item: undefined })}/></span>
        : <select aria-label="Class at the other end" value={picking ? "one" : type ?? ""} onChange={event => {
          setPicking(event.target.value === "one");
          if (event.target.value !== "one") change({ ...condition, type: event.target.value || undefined });
        }}><option value="">any record</option>{schema.classes.filter(one => one.records > 0).map(one => <option key={one.item.id} value={one.item.id}>{one.item.label}</option>)}
          <option value="one">one record…</option></select>}
    </div>
    {picking && !item && <RecordPicker type={far} onPick={found => { names.set(found.id, found.label); setPicking(false); change({ ...condition, type: undefined, item: found.id }); }}/>}
    {!none && depth + 1 < LIMITS.nesting && (where.length > 0 || room > 0) && <Conditions {...{ schema, where, type: far, room, names }} depth={depth + 1}
      change={next => change({ ...condition, where: next.length ? next : undefined })}/>}
  </div>;
}

function ValueRow({ condition, values, change }: { condition: ValueCondition; values: ReturnType<typeof attributes>; change: (next: ValueCondition) => void }) {
  const compares = condition.test !== "present" && condition.test !== "absent";
  return <div className="fields">
    <select aria-label="Attribute" value={condition.predicate} onChange={event => change({ ...condition, predicate: event.target.value })}>
      {values.map(({ item }) => <option key={item.id} value={item.id}>{item.label}</option>)}</select>
    <select aria-label="Comparison" value={condition.test} onChange={event => {
      const test = event.target.value as ValueCondition["test"];
      change({ predicate: condition.predicate, test, ...(test === "present" || test === "absent" ? {} : { value: condition.value ?? "" }) });
    }}>{VALUE_TESTS.map(([test, words]) => <option key={test} value={test}>{words}</option>)}</select>
    {compares && <input aria-label="Value" value={condition.value ?? ""} maxLength={LIMITS.text} placeholder="Value, or a date like 2026-12-30"
      onChange={event => change({ ...condition, value: event.target.value })}/>}
  </div>;
}

/** Finds one record by name. */
export function RecordPicker({ type, onPick, label = "Find a record" }: { type?: string; onPick: (item: Item) => void; label?: string }) {
  const { lookOf } = useData();
  const [text, setText] = useState("");
  const id = useId();
  const found = useAnswer("search", { text, type, category: "entity", limit: 8 }, text ? 180 : 0);
  return <div className="picker">
    <label htmlFor={id}>{label}</label>
    <input id={id} type="search" value={text} maxLength={96} autoComplete="off" spellCheck={false} onChange={event => setText(event.target.value)}/>
    <div className="picker-list">{found.last?.data?.items.map(item => <ItemRow key={item.id} item={item} lookOf={lookOf} detail={found.last?.data?.also?.[item.id] && ` · also called ${found.last.data.also[item.id]}`} onClick={() => onPick(item)}/>)}
      {found.last?.total === 0 && <p className="hint">Nothing found.</p>}
      {!found.last?.data && <ListState pages={found} what="records"/>}</div>
  </div>;
}

export function useNames() {
  return useRef(new Map<string, string>()).current;
}
export const emptyQuestion = (schema: Schema): Question => ({ type: [...schema.classes].sort((a, b) => b.records - a.records)[0]?.item.id ?? "", where: [] });
