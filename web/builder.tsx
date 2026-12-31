import { useId, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { LIMITS, type Condition, type Item, type LinkCondition, type ValueCondition } from "../contract/explorer";
import { useAnswer, useData } from "./data";
import { Button, Icon, ItemRow, ListState } from "./parts";
import { attributes, farClass, isLink, joint, options, VALUE_TESTS, type Question, type Schema } from "./question";
import { number } from "./words";

/** How many conditions a question has, nested ones included. */
export const size = (where: Condition[]): number => where.reduce((sum, one) => sum + 1 + (isLink(one) ? size(one.where ?? []) : 0), 0);

/** Says where the records of a class are from, if another class has the same name. */
export type SourceOf = (id: string) => string | undefined;
/** Like `apart`, which knows only classes with records of their own. All records of a broad class can be in its narrower ones. */
export function useSources(schema?: Schema): SourceOf {
  const { origins } = useData();
  return useMemo(() => {
    const found = new Map<string, string>(), narrower = new Map<string, string[]>(), named = new Map<string, string[]>();
    for (const { item, broader, records } of schema?.classes ?? []) {
      for (const id of broader) narrower.set(id, [...narrower.get(id) ?? [], item.id]);
      if (records) named.set(item.label, [...named.get(item.label) ?? [], item.id]);
    }
    if (origins.length > 1) for (const id of [...named.values()].filter(ids => ids.length > 1).flat()) {
      const family = new Set([id]);
      for (const one of family) for (const next of narrower.get(one) ?? []) family.add(next);
      found.set(id, origins.filter(({ classes }) => classes.some(({ item }) => family.has(item.id))).map(({ name }) => name).join(" and "));
    }
    return id => found.get(id) || undefined;
  }, [schema, origins]);
}

const SEVERAL = "In several sources", OTHERS = "Broader or calculated";

/** A menu of classes, in the colour and with the mark of the class that the sentence is about. With several sources, each has its own part of the menu. */
export function ClassMenu({ schema, sourceOf, id, label, value, about = value, counts, change, children }: {
  schema: Schema; sourceOf: SourceOf; id?: string; label?: string; value: string; about?: string; counts?: boolean; change: (value: string) => void; children?: ReactNode;
}) {
  const { origins } = useData();
  const groups = useMemo(() => {
    const places = new Map<string, string>();
    for (const { name, classes } of origins) for (const { item } of classes) places.set(item.id, places.has(item.id) ? SEVERAL : name);
    const classes = schema.classes.filter(({ records }) => records > 0);
    return [...origins.map(({ name }) => name), SEVERAL, OTHERS].map(name => ({ name, classes: classes.filter(({ item }) => (places.get(item.id) ?? OTHERS) === name) })).filter(({ classes }) => classes.length);
  }, [schema, origins]);
  const list = (classes: Schema["classes"]) => classes.map(({ item, records }) => {
    const source = sourceOf(item.id);
    return <option key={item.id} value={item.id}>{item.label}{source && `, ${source}`}{counts && ` (${number(records)})`}</option>;
  });
  return <ClassChip type={about}><select id={id} aria-label={label} value={value} onChange={event => change(event.target.value)}>
    {children}{groups.length > 1 && origins.length > 1 ? groups.map(({ name, classes }) => <optgroup key={name} label={name}>{list(classes)}</optgroup>) : groups.map(({ classes }) => list(classes))}
  </select></ClassChip>;
}

/** Something in the colour and with the mark of a class. */
function ClassChip({ type, children }: { type?: string; children: ReactNode }) {
  const { lookOf } = useData();
  const { ink, fill, darkInk, darkFill, icon } = lookOf({ category: "entity", type } as Item);
  return <span className="class-chip" style={{ "--ink": ink, "--fill": fill, "--dark-ink": darkInk, "--dark-fill": darkFill } as CSSProperties}><Icon name={icon} size={17}/>{children}</span>;
}

interface Props { schema: Schema; sourceOf: SourceOf; where: Condition[]; type?: string; depth: number; room: number; names: Map<string, string>; change: (where: Condition[]) => void }

/** Conditions on one kind of record, each on a line that reads on from the one before. A link can have more conditions, on the records it leads to. */
export function Conditions({ schema, sourceOf, where, type, depth, room, names, change }: Props) {
  const links = options(schema, type), values = attributes(schema, type);
  /** A new condition starts with what the definitions say these records have, and among links with the most common one. */
  const likely = ({ term, direction }: typeof links[number]) => (direction === "out" && term.from.length ? 2e9 : direction === "in" && term.to.length ? 1e9 : 0) + term.links;
  const replace = (place: number, next?: Condition) => change(where.flatMap((one, i) => i !== place ? [one] : next ? [next] : []));
  const lines = useRef<HTMLDivElement>(null);
  const add = (next: Condition) => {
    change([...where, next]);
    focusOn(lines, `:scope > :nth-child(${where.length + 1}) select`);
  };
  return <div className="ask-lines" ref={lines}>
    {where.map((condition, i) => <div className="ask-line" key={i}>
      <span className="joint">{joint(where, i)}</span>
      {isLink(condition) ? <LinkFields {...{ schema, sourceOf, condition, links, depth, room, names }} change={next => replace(i, next)}/>
        : <ValueFields condition={condition} values={values} change={next => replace(i, next)}/>}
      <Button icon="close" label="Remove this condition" hideLabel kind="quiet" onClick={() => { replace(i); focusOn(lines, ":scope > .adding button"); }}/>
    </div>)}
    {room > 0 && links.length + values.length > 0 && <div className={depth ? "ask-line adding theirs" : "ask-line adding"}><span/><div className="fields">
      {links.length > 0 && <Button icon="add" label={depth ? "And a link of theirs" : "Add a link"} kind="text" onClick={() => {
        const { term, direction } = links.reduce((best, one) => likely(one) > likely(best) ? one : best);
        add({ predicate: term.item.id, direction });
      }}/>}
      {values.length > 0 && <Button icon="add" label={depth ? "And an attribute of theirs" : "Add an attribute"} kind="text"
        onClick={() => add({ predicate: (values.find(({ from }) => from.length) ?? values[0]).item.id, test: "present" })}/>}
    </div></div>}
  </div>;
}

/** Whoever changes a line by keyboard goes on from what is new in it. What had the focus may be gone by then. */
export const focusOn = (line: RefObject<HTMLElement | null>, wanted: string) => { setTimeout(() => line.current?.querySelector<HTMLElement>(wanted)?.focus()); };

function LinkFields({ schema, sourceOf, condition, links, depth, room, names, change }: Omit<Props, "where" | "type" | "change"> & {
  condition: LinkCondition; links: ReturnType<typeof options>; change: (next: LinkCondition) => void;
}) {
  const { predicate, direction, count = 1, type, item, where = [] } = condition;
  const [picking, setPicking] = useState(false);
  const line = useRef<HTMLDivElement>(null);
  const term = links.find(one => one.term.item.id === predicate && one.direction === direction)?.term;
  const leads = term && farClass(term, direction), far = type ?? leads, any = schema.classes.find(({ item }) => item.id === leads)?.item, source = any && sourceOf(any.id);
  const none = count === "none";
  return <div className="condition" ref={line}>
    <div className="fields">
      <select aria-label="How many" value={none ? "none" : "some"} onChange={event => change({ ...condition, count: event.target.value === "none" ? "none" : 1 })}>
        <option value="some">at least</option><option value="none">no</option></select>
      {!none && <input aria-label="Number of records" type="number" min={1} max={1_000_000} value={count || ""}
        onChange={event => change({ ...condition, count: Math.min(Math.max(Math.floor(Number(event.target.value)), 1), 1_000_000) })}/>}
      <select aria-label="Link" value={direction + predicate} onChange={event => {
        const next = links.find(one => one.direction + one.term.item.id === event.target.value)!;
        change({ predicate: next.term.item.id, direction: next.direction, count });
      }}>{(["out", "in"] as const).map(way => links.some(({ direction }) => direction === way) && <optgroup key={way} label={way === "out" ? "From these records" : "To these records"}>
        {links.filter(({ direction }) => direction === way).map(({ term: { item } }) => <option key={item.id} value={way + item.id}>{item.label}</option>)}</optgroup>)}</select>
      {/* "Recorded receptor link" already says that it is one. */}
      <span>{/links?$/i.test(term?.item.label ?? "") ? "" : count === 1 ? "link " : "links "}{direction === "out" ? "to" : "from"}</span>
      {item ? <><ClassChip type={far}><b>{names.get(item)}</b></ClassChip><Button icon="close" label="Any record" hideLabel kind="quiet" onClick={() => { change({ ...condition, item: undefined }); focusOn(line, ".class-chip select"); }}/></>
        : <ClassMenu schema={schema} sourceOf={sourceOf} label="Class at the other end" value={picking ? "one" : type ?? ""} about={far} change={value => {
          setPicking(value === "one");
          if (value === "one") focusOn(line, ".picker input");
          else change({ ...condition, type: value || undefined });
        }}><option value="">any {any ? any.label + (source ? `, ${source}` : "") : "record"}</option><option value="one">one record…</option></ClassMenu>}
    </div>
    {picking && !item && <RecordPicker type={far} onPick={found => {
      names.set(found.id, found.label);
      setPicking(false);
      change({ ...condition, type: undefined, item: found.id });
      focusOn(line, ".class-chip + button");
    }}/>}
    {!none && depth + 1 < LIMITS.nesting && (where.length > 0 || room > 0) && <Conditions {...{ schema, sourceOf, where, type: far, room, names }} depth={depth + 1}
      change={next => change({ ...condition, where: next.length ? next : undefined })}/>}
  </div>;
}

function ValueFields({ condition, values, change }: { condition: ValueCondition; values: ReturnType<typeof attributes>; change: (next: ValueCondition) => void }) {
  const compares = condition.test !== "present" && condition.test !== "absent";
  return <div className="condition"><div className="fields">
    <select aria-label="Attribute" value={condition.predicate} onChange={event => change({ ...condition, predicate: event.target.value })}>
      {values.map(({ item }) => <option key={item.id} value={item.id}>{item.label}</option>)}</select>
    <select aria-label="Comparison" value={condition.test} onChange={event => {
      const test = event.target.value as ValueCondition["test"];
      change({ predicate: condition.predicate, test, ...(test === "present" || test === "absent" ? {} : { value: condition.value ?? "" }) });
    }}>{VALUE_TESTS.map(([test, words]) => <option key={test} value={test}>{words}</option>)}</select>
    {compares && <input aria-label="Value" value={condition.value ?? ""} maxLength={LIMITS.text} placeholder="Value, or a date like 2026-12-30"
      onChange={event => change({ ...condition, value: event.target.value })}/>}
  </div></div>;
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

/** Starts with the class of most records. A broader one would only repeat those of its narrower classes. */
export function emptyQuestion({ classes }: Schema): Question {
  const broader = new Set(classes.flatMap(({ broader }) => broader)), wide = (one: typeof classes[number]) => Number(broader.has(one.item.id));
  return { type: [...classes].sort((a, b) => wide(a) - wide(b) || b.records - a.records)[0].item.id, where: [] };
}
