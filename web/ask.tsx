import { useEffect, useMemo, useRef, useState } from "react";
import { LIMITS, type Item } from "../contract/explorer";
import { ClassMenu, Conditions, emptyQuestion, size, useSources, type SourceOf } from "./builder";
import { countInWords, toInput, usualGroup, type Counting } from "./compare";
import { useAnswer, useData } from "./data";
import { AnswerMap } from "./map";
import { PaneBody } from "./pane";
import { Button, Copy, Dialog, Icon, ListState, Mark, SourceName, type IconName } from "./parts";
import { inWords, isLink, type Question, type Schema } from "./question";
import { examplesFor, read, type Confused, type Example, type Understood } from "./reading";
import { Compare } from "./totals";
import { number, plural } from "./words";
import "./questions.css";

type Show = "records" | "compare" | "map";
const SHOWS: [Show, string, IconName][] = [["records", "Records", "table"], ["compare", "Count and compare", "bars"], ["map", "Map", "map"]];

/** What someone is asking. It is kept while they look at a record elsewhere, so they can come back to it. */
export interface Asking {
  text: string;
  question?: Question;
  asked?: Question;
  /** The question is open again, and its answer waits. */
  editing?: boolean;
  /** Goes up with every question, also when it is the same one again. */
  round: number;
  show: Show;
  counting?: Counting;
  /** Labels of the records that conditions name. */
  names: Map<string, string>;
}
export const nothingAsked = (): Asking => ({ text: "", round: 0, show: "records", names: new Map() });
interface Props { state: Asking; change: (next: Partial<Asking>) => void; open: (item: Item) => void; dark: boolean }
/** `told` has the same names as `schema`, except that classes with the same one say which source they are from. Questions are read with the first and shown with the second. */
type Names = { schema: Schema; told: Schema; sourceOf: SourceOf };

/** Questions without a query language: in plain words, or put together from menus. The page belongs to the question first, and then to its answer. */
export function Ask(props: Props) {
  const { state } = props;
  const found = useAnswer("schema", {}), schema = found.last?.data, sourceOf = useSources(schema);
  const told = useMemo(() => schema && { ...schema, classes: schema.classes.map(term => {
    const source = sourceOf(term.item.id);
    return source ? { ...term, item: { ...term.item, label: `${term.item.label} (${source})` } } : term;
  }) }, [schema, sourceOf]);
  if (!schema || !told) return <main className="asking" id="main"><h1>What do you want to know?</h1><ListState pages={found} what="definitions"/></main>;
  if (!schema.classes.some(({ records }) => records)) {
    return <main className="asking" id="main"><h1>There is nothing to ask about yet</h1><p className="lead">You can't see any records. If you expected some, ask the person who manages access.</p></main>;
  }
  const names = { schema, told, sourceOf };
  return state.asked && !state.editing ? <Answered key={state.round} {...props} {...names} question={state.asked}/> : <Asks {...props} {...names}/>;
}

function Asks({ schema, told, sourceOf, state, change }: Props & Names) {
  const { text, question = emptyQuestion(schema), asked, names } = state;
  const [problem, setProblem] = useState<Confused>();
  const field = useRef<HTMLInputElement>(null);
  const examples = useMemo(() => examplesFor(schema), [schema]);
  // On a phone the keyboard would cover half of the page.
  useEffect(() => { if (matchMedia("(pointer: fine)").matches) field.current!.select(); }, []);
  const write = (text: string) => { change({ text }); setProblem(undefined); };
  const put = ({ question, counting, map }: Understood) => {
    // What was counted for one class means nothing for another.
    const kept = counting ?? (question.type === asked?.type ? state.counting : undefined);
    change({ question, asked: question, editing: false, round: state.round + 1, counting: kept, show: map ? "map" : counting ? "compare" : state.show === "compare" && !kept ? "records" : state.show });
  };
  const understand = (words: string) => {
    write(words);
    const reading = read(words, schema, told);
    if (!("problem" in reading)) return put(reading);
    setProblem(reading);
    field.current!.focus();
  };
  const incomplete = JSON.stringify(question.where).includes('"value":""');
  return <main className="asking" id="main">
    <h1>What do you want to know?</h1>
    <form className="search-bar" onSubmit={event => { event.preventDefault(); understand(text); }}>
      <Icon name="ask"/>
      <input ref={field} aria-label="In your own words" value={text} maxLength={300} autoComplete="off" placeholder={examples[0]?.words} onChange={event => write(event.target.value)}/>
      <button type="submit" className="button main" disabled={!text.trim()}>Ask</button>
    </form>
    {problem ? <div role="alert" className="asked-back"><p>{problem.problem}</p>
      {problem.choices?.map(one => <button key={JSON.stringify(one)} type="button" onClick={() => put(one)}>{one.counting ? countInWords({ question: one.question, counting: one.counting }, told) : inWords(one.question, told)}</button>)}
      {problem.names?.map(({ name, about, words }) => <button key={name} type="button" onClick={() => understand(words)}><b>{name}</b><small>{about}</small></button>)}
      {problem.starts?.map(one => <button key={one} type="button" onClick={() => { write(one); field.current!.focus(); }}>{one}…</button>)}</div>
      : <div className="ask-examples" role="group" aria-label="Examples">{examples.map(one => <button key={one.words} type="button" onClick={() => understand(one.words)}><Named {...one}/></button>)}</div>}
    <p className="hint">Your words stay in this browser. An answer only covers data you can see.</p>
    <h2>Or put it together</h2>
    <section className="ask-card" aria-label="Question">
      <div className="ask-line"><label className="joint" htmlFor="class">Find</label><div className="fields">
        <ClassMenu schema={schema} sourceOf={sourceOf} id="class" value={question.type} counts change={type => change({ question: { type, where: [] } })}/><span>records</span></div></div>
      <Conditions schema={schema} sourceOf={sourceOf} where={question.where} type={question.type} depth={0} room={LIMITS.conditions - size(question.where)} names={names}
        change={where => change({ question: { ...question, where } })}/>
      <footer><Button kind="main" icon="search" label="Find records" disabled={incomplete} onClick={() => { write(""); put({ question }); }}/>
        {asked && <Button icon="back" label="Back to the answer" onClick={() => change({ question: asked, editing: false })}/>}
        {question.where.length > 0 && <p>{inWords(question, told, names)}</p>}</footer>
    </section>
  </main>;
}

/** An example, with the names in it in bold: they are what someone can change. */
function Named({ words, names }: Example) {
  let end = 0;
  return <>{names.map(name => {
    const start = words.indexOf(name, end), before = words.slice(end, start);
    end = start + name.length;
    return <span key={name}>{before}<b>{name}</b></span>;
  })}{words.slice(end)}</>;
}

/** The question in one sentence, and everything else for its answer. */
function Answered({ question, schema, told, sourceOf, state: { show, counting, names }, change, open, dark }: Props & Names & { question: Question }) {
  const { lookOf } = useData();
  const answer = useAnswer("pattern", { ...question, limit: 50 });
  // A live source doesn't always count, so there may be records without a total.
  const total = answer.last?.total, found = answer.all.some(page => page.data?.matches.length);
  const places = useAnswer("places", schema.places ? { ...question, limit: LIMITS.maxPage } : undefined);
  const mapped = !!places.all[0]?.total;
  const [request, setRequest] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  // The field that had the focus is gone. From here, the next key leads into the answer.
  useEffect(() => { title.current!.focus({ preventScroll: true }); }, []);
  const counts = show === "compare" ? counting : undefined;
  const sent = JSON.stringify(counts ? { v: 1, op: "totals", input: toInput({ question, counting: counts }, schema) } : { v: 1, op: "pattern", input: question }, null, 2);
  const usual = (): Counting => ({ measure: "records", by: [usualGroup(schema, question.type)] });
  return <main className="pane answered" id="main">
    <div className="pane-head"><Mark look={lookOf({ category: "entity", type: question.type } as Item)}/>
      <h1 ref={title} tabIndex={-1}>{counts ? countInWords({ question, counting: counts }, told, names).replace(/\.$/, "") : inWords(question, told, names)}</h1>
      <Button icon="edit" label="Edit" onClick={() => change({ editing: true })}/></div>
    <section className="pane" aria-label="Answer">
      <div className="pane-head">
        <div role="status"><h2>{total === undefined ? answer.loading ? "Looking…" : found ? "Records that match" : "No answer" : total ? plural(total, "record") : "No records match"}</h2></div>
        {found && <div className="switch" role="group" aria-label="Show as">{SHOWS.filter(([key]) => key !== "map" || mapped).map(([key, label, icon]) =>
          <Button key={key} icon={icon} label={label} pressed={show === key || key === "records" && show === "map" && !mapped} onClick={() => change({ show: key, ...(key === "compare" && !counting ? { counting: usual() } : {}) })}/>)}</div>}
        <Button icon="code" label="Show the request" kind="text" onClick={() => setRequest(true)}/>
      </div>
      {!found && answer.last?.complete && <p className="pane-note">Something that isn't recorded here may still exist at the source.</p>}
      {show === "map" && !mapped && !places.loading && <p className="pane-note">There is no map, because these records have no coordinates and link to none that have.</p>}
      {counts ? found && <Compare question={question} counting={counts} schema={schema} told={told} sourceOf={sourceOf} names={names} open={open} change={counting => change({ counting })}/>
        : show === "map" && mapped ? <AnswerMap question={question} pages={places} dark={dark} open={open}/>
        : <Records question={question} schema={schema} answer={answer} open={open}/>}
    </section>
    {request && <Dialog title="The request" onClose={() => setRequest(false)} wide><p>This is how the page asked the server.</p><pre>{sent}</pre><p className="row"><Copy text={sent} label="Copy"/></p></Dialog>}
  </main>;
}

function Records({ question, schema, answer, open }: { question: Question; schema: Schema; answer: ReturnType<typeof useAnswer<"pattern">>; open: (item: Item) => void }) {
  const { graphs, lookOf } = useData();
  const matches = answer.all.flatMap(page => page.data?.matches ?? []);
  // Nobody has any of the links that were ruled out, so they need no column.
  const links = question.where.filter(isLink).flatMap(({ predicate, count }, i) => count === "none" ? [] : [{ i, label: schema.relationships.find(({ item }) => item.id === predicate)?.item.label ?? predicate }]);
  // The marks show the narrowest class of each record, so a column says what they mean as soon as there are several.
  const mixed = matches.some(({ item }) => item.type !== question.type);
  return <>
    {matches.length > 0 && <PaneBody answer={question} label="Records"><table className="wide">
      <thead><tr><th scope="col">Record</th>{mixed && <th scope="col">Class</th>}{links.map(({ i, label }) => <th scope="col" key={i}>{label}</th>)}<th scope="col">Source</th></tr></thead>
      <tbody>{matches.map(({ item, counts }) => <tr key={item.id}><td><span className="named"><Mark look={lookOf(item)} size={24}/>
        <button type="button" className="cell" onClick={() => open(item)}>{item.label}</button></span></td>
        {mixed && <td>{item.typeLabel}</td>}{links.map(({ i }) => <td key={i}>{number(counts[i])}</td>)}<td><SourceName graphs={graphs} id={item.graph}/></td></tr>)}</tbody></table></PaneBody>}
    <ListState pages={answer} what="matches"/>
  </>;
}
