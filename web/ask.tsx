import { useEffect, useMemo, useRef, useState } from "react";
import { LIMITS, type Item } from "../contract/explorer";
import { Conditions, emptyQuestion, size } from "./builder";
import { countInWords, usualGroup, type Counting } from "./compare";
import { useAnswer, useData } from "./data";
import { AnswerMap } from "./map";
import { Button, Icon, ListState, Mark, type IconName } from "./parts";
import { inWords, isLink, type Question, type Schema } from "./question";
import { examplesFor, read, type Confused, type Understood } from "./reading";
import { Compare } from "./totals";
import { from, number, plural } from "./words";

type Show = "records" | "compare" | "map";
const SHOWS: [Show, string, IconName][] = [["records", "Records", "table"], ["compare", "Count and compare", "bars"], ["map", "Map", "map"]];

/** What someone is asking. It is kept while they look at a record elsewhere, so they can come back to it. */
export interface Asking {
  text: string;
  question?: Question;
  asked?: Question;
  /** Goes up with every question, also when it is the same one again. */
  round: number;
  show: Show;
  counting?: Counting;
  /** Labels of the records that conditions name. */
  names: Map<string, string>;
}
export const nothingAsked = (): Asking => ({ text: "", round: 0, show: "records", names: new Map() });
interface Props { state: Asking; change: (next: Partial<Asking>) => void; open: (item: Item) => void; dark: boolean }

/** Questions without a query language: build one from menus, or write it and see how it was understood. */
export function Ask(props: Props) {
  const schema = useAnswer("schema", {});
  const known = schema.last?.data;
  return <main className="page" id="main">
    <h1>Ask</h1>
    <p className="lead">Find records by how they are linked, then count and compare them. The answer only covers data you can see.</p>
    {known ? known.classes.some(term => term.records > 0) ? <Builder schema={known} {...props}/> : <p>There are no records for you to ask about.</p>
      : <ListState pages={schema} what="definitions"/>}
  </main>;
}

function Builder({ schema, state, change, open, dark }: Props & { schema: Schema }) {
  const { text, question = emptyQuestion(schema), asked, names } = state;
  const [problem, setProblem] = useState<Confused>();
  // A live source can have another answer to the same question by now.
  const live = useData().graphs.some(graph => graph.live);
  const edit = (next: Question) => { change({ question: next }); setProblem(undefined); };
  // What was counted for one class means nothing for another.
  const put = ({ question, counting, map }: Understood) => {
    const kept = counting ?? (question.type === asked?.type ? state.counting : undefined);
    change({ question, asked: question, round: state.round + 1, counting: kept, show: map ? "map" : counting ? "compare" : state.show === "compare" && !kept ? "records" : state.show });
    setProblem(undefined);
  };
  const understand = (words: string) => {
    change({ text: words });
    const reading = read(words, schema);
    if ("problem" in reading) setProblem(reading);
    else put(reading);
  };
  const incomplete = JSON.stringify(question.where).includes('"value":""');
  const examples = useMemo(() => examplesFor(schema).map(({ words }) => words), [schema]);
  return <>
    <form className="words" onSubmit={event => { event.preventDefault(); understand(text); }}>
      <label htmlFor="question">In your own words</label>
      <div className="row"><input id="question" value={text} maxLength={300} autoComplete="off" placeholder={examples[0]} onChange={event => { change({ text: event.target.value }); setProblem(undefined); }}/>
        <button type="submit" className="button main" disabled={!text.trim()}>Ask</button></div>
      {problem ? <div role="alert" className="problem"><p>{problem.problem}</p>
        {problem.choices?.map(one => <Button key={JSON.stringify(one)} label={one.counting ? countInWords({ question: one.question, counting: one.counting }, schema) : inWords(one.question, schema)} onClick={() => put(one)}/>)}
        {problem.names?.map(({ name, about, words }) => <Button key={name} label={name} title={about} onClick={() => understand(words)}/>)}
        {problem.starts?.map(one => <Button key={one} label={one + "…"} onClick={() => { change({ text: one }); setProblem(undefined); document.getElementById("question")?.focus(); }}/>)}</div>
        : <><p className="hint">Your words stay in this browser. Only the question below is sent. For example:</p>
          <div className="examples">{examples.map(one => <button key={one} type="button" className="link" onClick={() => understand(one)}>{one}</button>)}</div></>}
    </form>
    <section className="builder" aria-label="Question">
      <div className="fields"><label htmlFor="class">Find</label>
        <select id="class" value={question.type} onChange={event => edit({ type: event.target.value, where: [] })}>
          {schema.classes.filter(term => term.records > 0).map(({ item, records }) => <option key={item.id} value={item.id}>{item.label} ({number(records)})</option>)}</select>
        <span>records{question.where.length ? " with" : ""}</span></div>
      <Conditions schema={schema} where={question.where} type={question.type} depth={0} room={LIMITS.conditions - size(question.where)} names={names}
        change={where => edit({ ...question, where })}/>
      <p className="meaning"><Icon name="ask"/><span>{inWords(question, schema, names)}</span></p>
      <div className="row"><Button kind="main" icon="search" label="Find records" disabled={incomplete} onClick={() => put({ question })}/>
        <details><summary>Show the request</summary><pre>{JSON.stringify({ v: 1, op: "pattern", input: question }, null, 2)}</pre></details></div>
    </section>
    {asked && <Answer key={JSON.stringify([asked, live && state.round])} question={asked} schema={schema} state={state} change={change} open={open} dark={dark}/>}
  </>;
}

function Answer({ question, schema, state: { round, show, counting, names }, change, open, dark }: Omit<Props, "state"> & { question: Question; schema: Schema; state: Asking }) {
  const answer = useAnswer("pattern", { ...question, limit: 50 });
  // A live source doesn't always count, so there may be records without a total.
  const total = answer.last?.total, found = answer.all.some(page => page.data?.matches.length);
  const places = useAnswer("places", schema.places ? { ...question, limit: LIMITS.maxPage } : undefined);
  const mapped = !!places.all[0]?.total;
  // What was asked for comes into view, also when someone returns from a record they looked at.
  const place = useRef<HTMLElement>(null);
  useEffect(() => { place.current!.scrollIntoView({ block: "start" }); }, [round]);
  const usual = (): Counting => ({ measure: "records", by: [usualGroup(schema, question.type)] });
  return <section className="answer" aria-label="Answer" ref={place}>
    <h2>{total === undefined ? answer.loading ? "Looking…" : found ? "Records that match" : "No answer" : total ? plural(total, "record") : "No records match"}</h2>
    <p className="hint">{inWords(question, schema, names)}. {!total && answer.last?.complete && "Something that isn't recorded here may still exist at the source."}</p>
    {found && <div className="switch" role="group" aria-label="Show as">{SHOWS.filter(([key]) => key !== "map" || mapped).map(([key, label, icon]) =>
      <Button key={key} icon={icon} label={label} pressed={show === key || key === "records" && show === "map" && !mapped} onClick={() => change({ show: key, ...(key === "compare" && !counting ? { counting: usual() } : {}) })}/>)}</div>}
    {show === "map" && !mapped && !places.loading && <p className="hint">There is no map, because these records have no coordinates and link to none that have.</p>}
    {show === "compare" && counting ? found && <Compare question={question} counting={counting} schema={schema} names={names} open={open} change={counting => change({ counting })}/>
      : show === "map" && mapped ? <AnswerMap question={question} pages={places} dark={dark} open={open}/>
      : <Records question={question} schema={schema} answer={answer} open={open}/>}
  </section>;
}

function Records({ question, schema, answer, open }: { question: Question; schema: Schema; answer: ReturnType<typeof useAnswer<"pattern">>; open: (item: Item) => void }) {
  const { graphs, lookOf } = useData();
  const matches = answer.all.flatMap(page => page.data?.matches ?? []);
  const links = question.where.filter(isLink);
  const label = (id: string) => schema.relationships.find(({ item }) => item.id === id)?.item.label ?? id;
  return <>
    {matches.length > 0 && <div className="scroll"><table><thead><tr><th scope="col">Record</th>{links.map((one, i) => <th scope="col" key={i}>{label(one.predicate)}</th>)}<th scope="col">Source</th></tr></thead>
      <tbody>{matches.map(({ item, counts }) => <tr key={item.id}><td><span className="named"><Mark look={lookOf(item)} size={24}/>
        <button type="button" className="cell" onClick={() => open(item)}>{item.label}</button></span></td>
        {counts.map((count, i) => <td key={i}>{number(count)}</td>)}<td>{from(graphs, item.graph)}</td></tr>)}</tbody></table></div>}
    <ListState pages={answer} what="matches"/>
  </>;
}
