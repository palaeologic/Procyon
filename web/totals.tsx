import { useRef, useState } from "react";
import { LIMITS, type GroupKey, type Grouping, type Hop, type Item, type Measure, type Outputs, type Reply, type Totals } from "../contract/explorer";
import { ask } from "./api";
import { classAt, countInWords, dateInWords, groupName, holdsDates, measureName, orderOf, shortNumber, toInput, usualGroup, type Counting } from "./compare";
import { useAnswer, useData } from "./data";
import { cell, save } from "./export";
import { PaneBody } from "./pane";
import { Button, Dialog, ListState, Mark, SourceName } from "./parts";
import { attributes, farClass, options, type Question, type Schema } from "./question";
import { from, number, plural } from "./words";

/** `told` has the names of `schema`, where classes with the same one say which source they are from. */
interface Props { question: Question; counting: Counting; schema: Schema; told: Schema; names: Map<string, string>; change: (next: Counting) => void; open: (item: Item) => void }
type Row = Outputs["totals"]["rows"][number];

/** Counts the records of a question and compares them: a line of menus that reads like a sentence, and a table with a bar beside each number. */
export function Compare(props: Props) {
  const { question, counting, schema, told, change } = props;
  const { measure, of, by, keep } = counting;
  const usable = attributes(schema, question.type).filter(({ holds }) => holds === "numbers" || holds === "dates");
  const fits = (measure: Measure) => usable.filter(({ holds }) => holds === "numbers" || measure === "smallest" || measure === "largest");
  const dates = holdsDates(schema, of);
  const regroup = (next: Grouping[]) => change({ ...counting, by: next, order: undefined, down: undefined, ...(next.length ? {} : { keep: undefined }) });
  // On a narrow screen the numbers come first. The sentence above them says what is counted, until someone wants to change it.
  const [open, setOpen] = useState(() => !matchMedia("(max-width: 900px)").matches);
  /** Gets the focus when a part of the line goes away together with the button that had it. */
  const start = useRef<HTMLSelectElement>(null);
  const measures = (["records", "average", "sum", "smallest", "largest"] as const).filter(one => one === "records" || fits(one).length);
  return <>
    {!open ? <div className="pane-head counting"><Button icon="edit" label="Change what is counted" kind="text" onClick={() => setOpen(true)}/></div> : <div className="pane-head counting" role="group" aria-label="What to count and compare">
      <div className="fields"><label htmlFor="measure">Show the</label>
        <select ref={start} id="measure" value={measure} onChange={event => {
          const next = event.target.value as Measure, attribute = next === "records" ? undefined : (fits(next).find(({ item }) => item.id === of) ?? fits(next)[0]).item.id;
          change({ ...counting, measure: next, of: attribute, keep: undefined, order: undefined, down: undefined });
        }}>{measures.map(one => <option key={one} value={one}>{one === "records" ? "number of records" : one === "smallest" ? "smallest or earliest" : one === "largest" ? "largest or latest" : one}</option>)}</select>
        {of && <span>of</span>}
        {of && <select aria-label="Attribute to compare" value={of} onChange={event => change({ ...counting, of: event.target.value, keep: undefined })}>
          {fits(measure).map(({ item }) => <option key={item.id} value={item.id}>{item.label}</option>)}</select>}</div>
      {by.map((one, i) => <div className="fields" key={i}><span>{i ? "and for each" : "for each"}</span>
        <GroupPicker schema={schema} question={question} value={one} place={i + 1} change={next => regroup(by.map((other, at) => at === i ? next : other))}/>
        <Button icon="close" label={`Don't group by ${groupName(one, told, question)}`} hideLabel kind="quiet" onClick={() => { regroup(by.filter((_, at) => at !== i)); start.current!.focus(); }}/></div>)}
      {keep && <div className="fields"><span>only groups with</span>
        <select aria-label="At least or at most" value={keep.test} onChange={event => change({ ...counting, keep: { ...keep, test: event.target.value as "from" | "to" } })}>
          <option value="from">at least</option><option value="to">at most</option></select>
        <input aria-label="Limit for a group" autoFocus={!keep.value} type={dates && keep.measure !== "records" ? "date" : "number"} step="any" value={keep.value} onChange={event => change({ ...counting, keep: { ...keep, value: event.target.value } })}/>
        {of ? <select aria-label="Number to compare" value={keep.measure} onChange={event => change({ ...counting, keep: { ...keep, measure: event.target.value as Measure, value: "" } })}>
          <option value="records">records</option><option value={measure}>{measureName(measure, dates).toLowerCase()}</option></select> : <span>records</span>}
        <Button icon="close" label="Show every group" hideLabel kind="quiet" onClick={() => { change({ ...counting, keep: undefined }); start.current!.focus(); }}/></div>}
      {by.length < LIMITS.groupings && <Button icon="add" label={by.length ? "And for each…" : "For each…"} kind="text" onClick={() => regroup([...by, usualGroup(schema, question.type, by)])}/>}
      {by.length > 0 && !keep && <Button icon="filter" label="Leave out some groups" kind="text" onClick={() => change({ ...counting, keep: { measure: "records", test: "from", value: "" } })}/>}
    </div>}
    <Numbers {...props}/>
  </>;
}

const keyOf = ({ predicate, direction }: Hop) => `${direction}:${predicate}`;

/** One menu after another, from the records themselves to something they are linked to. */
function GroupPicker({ schema, question, value, place, change }: { schema: Schema; question: Question; value: Grouping; place: number; change: (next: Grouping) => void }) {
  const { apart } = useData();
  const along = value.along ?? [];
  const label = (id: string) => schema.classes.find(({ item }) => item.id === id)?.item.label;
  const withSource = (id: string) => {
    const item = schema.classes.find(({ item }) => item.id === id)?.item, source = item && apart(item);
    return item && item.label + (source ? `, ${source}` : "");
  };
  const level = (i: number) => {
    const before = along.slice(0, i), type = i ? classAt(schema, undefined, before) : question.type, name = type && label(type) || "linked record";
    const tail = value.by === "value" ? `value:${value.predicate}` : value.by, there = before.length ? { along: before } : {};
    const values = attributes(schema, type), links = i < LIMITS.along ? options(schema, type) : [];
    return <select key={i} aria-label={i ? `What of the ${name}, group ${place}` : `Group ${place}`} value={i < along.length ? keyOf(along[i]) : tail} onChange={event => {
      const [kind, id] = event.target.value.split(/:(.*)/);
      if (kind === "in" || kind === "out") change({ by: "record", along: [...before, { predicate: id, direction: kind }] });
      else if (kind === "value") change({ by: "value", predicate: id, ...there, ...(holdsDates(schema, id) ? { per: "month" } : {}) });
      else change(kind === "class" ? { by: "class", ...there } : { by: "record", along: before });
    }}>
      {i > 0 && <option value="record">itself</option>}
      <option value="class">{i ? "its class" : "class"}</option>
      {values.length > 0 && <optgroup label={i ? `Attributes of the ${name}` : "Attributes"}>{values.map(({ item }) => <option key={item.id} value={`value:${item.id}`}>{item.label}</option>)}</optgroup>}
      {links.length > 0 && <optgroup label={i ? `Linked to the ${name}` : "Linked records"}>{links.map(({ term, direction }) => {
        const far = farClass(term, direction), known = far && withSource(far);
        // A link that is called like the class it leads to needn't be named as well.
        return <option key={direction + term.item.id} value={`${direction}:${term.item.id}`}>{!known ? term.item.label : direction === "in" ? `${known} (${term.item.label} from another record)` : label(far) === term.item.label ? known : `${known} (${term.item.label})`}</option>;
      })}</optgroup>}
    </select>;
  };
  return <>{Array.from({ length: along.length + 1 }, (_, i) => level(i))}
    {value.by === "value" && holdsDates(schema, value.predicate) && <select aria-label={`Part of the date, group ${place}`} value={value.per ?? ""} onChange={event => {
      const { per: _, ...rest } = value;
      change({ ...rest, ...(event.target.value ? { per: event.target.value as "month" } : {}) });
    }}><option value="year">by year</option><option value="month">by month</option><option value="day">by day</option><option value="">as written</option></select>}</>;
}

const NOTHING = { missing: "None recorded", unreadable: "Not a date" };
/** What the records of a group share, in words. */
function keyInWords(key: GroupKey, grouping: Grouping, schema: Schema): string {
  if ("none" in key) return NOTHING[key.none];
  if ("item" in key) return key.item.label;
  return grouping.by === "value" && holdsDates(schema, grouping.predicate) ? dateInWords(key.value) : key.value || "Empty text";
}

function Numbers({ question, counting, schema, told, names, change, open }: Props) {
  const { graphs, lookOf, can, session: { notice }, snapshot } = useData();
  const { by } = counting;
  const input = toInput({ question, counting }, schema), { order, down } = orderOf(counting, schema);
  const answer = useAnswer("totals", { ...input, limit: 50 }, 150);
  // The last table stays, faded, until the next one is there. Its own sentence and columns go with it.
  const kept = useRef({ answer, counting });
  if (answer.last) kept.current = { answer, counting };
  const { answer: { all, last }, counting: shown } = answer.last || answer.failed ? { answer, counting } : kept.current;
  const [behind, setBehind] = useState<Row>();
  const data = last?.data, dates = data?.holds === "dates", rows = all.flatMap(page => page.data?.rows ?? []);
  const attribute = schema.relationships.find(({ item }) => item.id === shown.of)?.item;
  if (last?.reason === "budget") return <p className="pane-note" role="status">That makes too many groups, or takes too long to add up. Group by something with fewer different values, or narrow the question.</p>;

  // Records that belong nowhere are often the most. They have a number, but no bar that would dwarf the real groups.
  const isGroup = ({ key }: Row) => !key.some(one => "none" in one);
  const sizes = rows.map(row => isGroup(row) ? Number(row.totals[shown.measure] ?? 0) : 0);
  const [low, high] = [Math.min(0, ...sizes), Math.max(0, ...sizes)];
  // Records of several classes can have the same name, and their marks alone don't say which class is which.
  const mixed = shown.by.map((_, at) => new Set(rows.flatMap(({ key }) => "item" in key[at] ? key[at].item.typeLabel : [])).size > 1);
  const some = (which: "missing" | "unreadable") => !!shown.of && rows.some(({ totals }) => totals[which]);
  const heading = (key: Measure | "name", title: string, className?: string) => <th key={title} scope="col" className={className} aria-sort={order !== key ? undefined : down ? "descending" : "ascending"}>
    <button type="button" onClick={() => change({ ...counting, order: key, down: order === key ? !down : key !== "name" })}>{title}<span aria-hidden="true">{order !== key ? "" : down ? " ↓" : " ↑"}</span></button></th>;
  const records = (row: Row) => <button type="button" className="link" onClick={() => setBehind(row)} aria-label={`${plural(row.totals.records, "record")}, ${row.key.map((key, i) => keyInWords(key, shown.by[i], schema)).join(", ")}`}>{number(row.totals.records)}</button>;
  return <>
    {data && <PaneBody answer={shown} label="Numbers" className={last === answer.last ? "numbers" : "numbers old"} busy={answer.loading}>
      <Whole data={data} attribute={attribute} shown={rows.length ? last!.total : undefined} open={() => setBehind({ key: [], totals: data.whole })}/>
      {rows.length > 0 && <table>
        <caption className="unseen">{countInWords({ question, counting: shown }, told, names)}</caption>
        <thead><tr>{shown.by.map((one, i) => i ? <th key={i} scope="col">{groupName(one, told, question)}</th> : heading("name", groupName(one, told, question)))}
          {heading(shown.measure, measureName(shown.measure, dates, attribute?.label), "measure")}
          {shown.of && heading("records", "Records", "beside")}{some("missing") && <th scope="col" className="beside">No value</th>}{some("unreadable") && <th scope="col" className="beside">Not a {dates ? "date" : "number"}</th>}</tr></thead>
        <tbody>{rows.map((row, i) => <tr key={i}>
          {row.key.map((key, at) => <th key={at} scope="row">{"item" in key ? <span className="named"><Mark look={lookOf(key.item)} size={24}/><span>{key.item.label}{mixed[at] && <small> {key.item.typeLabel}</small>}</span></span> : "none" in key ? <em>{keyInWords(key, shown.by[at], schema)}</em> : keyInWords(key, shown.by[at], schema)}</th>)}
          <td className="measure"><div><span title={String(row.totals[shown.measure] ?? "")}>{shown.of ? inFigures(row.totals, shown.measure, dates) || <em>{row.totals.unreadable ? `Not a ${dates ? "date" : "number"}` : "No value"}</em> : records(row)}</span>
            {!(dates && shown.of) && isGroup(row) && row.totals[shown.measure] !== undefined && <span className="bar" aria-hidden="true"><i className={sizes[i] < 0 ? "below" : undefined} style={{ left: `${100 * (Math.min(sizes[i], 0) - low) / (high - low || 1)}%`, width: `${100 * Math.abs(sizes[i]) / (high - low || 1)}%` }}/></span>}</div></td>
          {shown.of && <td className="beside">{records(row)}</td>}{some("missing") && <td className="beside">{number(row.totals.missing ?? 0)}</td>}{some("unreadable") && <td className="beside">{number(row.totals.unreadable ?? 0)}</td>}
        </tr>)}</tbody></table>}
      {by.length > 0 && !rows.length && data.groups > 0 && <p className="hint">None of the {plural(data.groups, "group")} meets that condition.</p>}
    </PaneBody>}
    <div className="pane-foot"><ListState pages={answer} what="groups"/>
      {can("export") && rows.length > 0 && <Export input={input} attribute={attribute?.label} name={countInWords({ question, counting }, told, names)} heads={by.map(one => groupName(one, told, question))} words={(key, i) => keyInWords(key, by[i], schema)}
        sources={graphs.filter(({ role }) => role !== "ontology").map(({ id }) => from(graphs, id)).join(". ")} notice={notice} snapshot={snapshot}/>}</div>
    {behind && <Behind question={question} counting={shown} row={behind} schema={told} open={open} close={() => setBehind(undefined)}/>}
  </>;
}

const inFigures = (totals: Totals, which: Measure, dates: boolean) =>
  totals[which] === undefined ? "" : dates && which !== "records" ? dateInWords(String(totals[which])) : shortNumber(String(totals[which]));
const compared = ["average", "sum", "smallest", "largest"] as const;

/** The records as a whole, and everything a reader has to know about the numbers below. */
function Whole({ data: { whole, groups, repeated, holds }, attribute, shown = groups, open }: { data: Outputs["totals"]; attribute?: Item; shown?: number; open: () => void }) {
  const dates = holds === "dates", unit = dates ? "date" : "number";
  const hints = [
    attribute?.description ? `${attribute.label}: ${attribute.description}` : "",
    whole.missing ? `${plural(whole.missing, "record has", "records have")} no value. That is not the same as zero.` : "",
    whole.unreadable ? `${plural(whole.unreadable, `value isn't a ${unit}`, `values aren't ${unit}s`)} and ${whole.unreadable === 1 ? "is" : "are"} left out.` : "",
    repeated ? `${plural(repeated, "record belongs", "records belong")} to more than one group and ${repeated === 1 ? "counts" : "count"} in each, so the groups add up to more than the whole.` : "",
    shown < groups ? `${number(shown)} of ${plural(groups, "group")} ${shown === 1 ? "meets" : "meet"} your condition. The others are left out.` : "",
  ].filter(Boolean);
  return <>
    {attribute && <dl className="whole"><div><dt>All records</dt><dd><button type="button" className="link" onClick={open}>{number(whole.records)}</button></dd></div>
      {compared.filter(which => whole[which] !== undefined).map(which => <div key={which}><dt>{measureName(which, dates, attribute.label)}</dt><dd title={whole[which]}>{inFigures(whole, which, dates)}</dd></div>)}</dl>}
    {hints.length > 0 && <p className="hint">{hints.join(" ")}</p>}
  </>;
}

/** The records that one number was made from, with what each of them states. */
function Behind({ question, counting: { of, by }, row: { key, totals }, schema, open, close }: { question: Question; counting: Counting; row: Row; schema: Schema; open: (item: Item) => void; close: () => void }) {
  const { graphs, lookOf } = useData();
  const answer = useAnswer("pattern", { ...question, limit: 50, within: { by: key.length ? by : [], key: key.map(one => "item" in one ? { item: one.item.id } : one), ...(of ? { of } : {}) } });
  const title = of && schema.relationships.find(({ item }) => item.id === of)?.item.label, dates = holdsDates(schema, of);
  const figures = compared.filter(which => totals[which] !== undefined).map(which => `${measureName(which, dates)} ${inFigures(totals, which, dates)}`);
  return <Dialog title={plural(totals.records, "record")} onClose={close} wide>
    <p>{key.length ? key.map((one, i) => `${groupName(by[i], schema, question)}: ${keyInWords(one, by[i], schema)}`).join(". ") + "." : "All records that answer the question."}
      {figures.length > 0 && <> {title}: {figures.join(", ").toLowerCase()}.</>}</p>
    <p className="hint">Select a record to see it on the graph. The question stays here until you come back.</p>
    <div className="scroll"><table><thead><tr><th scope="col">Record</th>{title && <th scope="col">{title}</th>}<th scope="col">Source</th></tr></thead>
      <tbody>{answer.all.flatMap(page => page.data?.matches ?? []).map(({ item, values }) => <tr key={item.id}>
        <td><span className="named"><Mark look={lookOf(item)} size={24}/><button type="button" className="cell" onClick={() => open(item)}>{item.label}</button></span></td>
        {title && <td>{values?.length ? values.join(", ") : <em>No value</em>}</td>}<td><SourceName graphs={graphs} id={item.graph}/></td></tr>)}</tbody></table></div>
    <ListState pages={answer} what="records"/>
  </Dialog>;
}

/** Every group as a file, also those that aren't on screen yet. Numbers keep all their digits. */
function Export({ input, attribute, name, heads, words, sources, notice, snapshot }: {
  input: ReturnType<typeof toInput>; attribute?: string; name: string; heads: string[]; words: (key: GroupKey, i: number) => string; sources: string; notice?: string; snapshot?: string;
}) {
  const [state, setState] = useState<"ready" | "busy" | "failed">("ready");
  const write = async () => {
    setState("busy");
    const rows: Row[] = [];
    let reply: Reply<"totals">, cursor: string | undefined;
    do {
      reply = await ask("totals", { ...input, limit: LIMITS.maxPage, cursor }, snapshot);
      if (!reply.data) throw new Error("No answer");
      rows.push(...reply.data.rows);
      cursor = reply.next;
    } while (cursor);
    const { whole, holds } = reply.data!;
    const columns = (["records", "values", "missing", "unreadable", "sum", "average", "smallest", "largest"] as const).filter(one => whole[one] !== undefined);
    const title = (one: typeof columns[number]) => one === "values" ? "Values" : one === "missing" ? "Records without a value" : one === "unreadable" ? "Values that can't be read" : measureName(one, holds === "dates", attribute);
    const numbers = (totals: Totals) => columns.map(one => String(totals[one] ?? ""));
    const lines = [
      [...heads, ...columns.map(title)].map(cell),
      ...rows.map(({ key, totals }) => [...key.map((one, i) => cell(words(one, i))), ...numbers(totals)]),
      [...heads.map((_, i) => cell(i ? "" : "All records, each counted once")), ...numbers(whole)], [cell(name)], [cell(sources)], ...notice ? [[cell(notice)]] : [],
    ];
    save("procyon-totals.csv", "text/csv", lines.map(line => line.join(",")).join("\r\n") + "\r\n");
    setState("ready");
  };
  return <>{state === "failed" && <span role="alert">The file couldn't be written. Try again.</span>}
    <Button icon="save" label={state === "busy" ? "Writing the file…" : "Export as CSV"} disabled={state === "busy"} onClick={() => void write().catch(() => setState("failed"))}/></>;
}
