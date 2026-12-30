import { useState } from "react";
import { LIMITS, type Item } from "../contract/explorer";
import { Conditions, emptyQuestion, size, useNames } from "./builder";
import { useAnswer, useData } from "./data";
import { Button, Icon, ListState, Mark } from "./parts";
import { interpret, inWords, isLink, withNoun, type Question, type Reading, type Schema } from "./question";
import { from, number, plural } from "./words";

/** Questions without a query language: build one from menus, or write it and see how it was understood. */
export function Ask({ open }: { open: (item: Item) => void }) {
  const schema = useAnswer("schema", {});
  const known = schema.last?.data;
  return <main className="page" id="main">
    <h1>Ask</h1>
    <p className="lead">Find records by how they are linked. The answer only covers data you can see.</p>
    {known ? known.classes.some(term => term.records > 0) ? <Builder schema={known} open={open}/> : <p>There are no records for you to ask about.</p>
      : <ListState pages={schema} what="definitions"/>}
  </main>;
}

function Builder({ schema, open }: { schema: Schema; open: (item: Item) => void }) {
  const [question, setQuestion] = useState<Question>(() => emptyQuestion(schema));
  const [text, setText] = useState("");
  const [problem, setProblem] = useState<Extract<Reading, { problem: string }>>();
  const [asked, setAsked] = useState<Question>();
  const names = useNames();
  const change = (next: Question) => { setQuestion(next); setProblem(undefined); };
  const put = (next: Question) => { change(next); setAsked(next); };
  const read = (words: string) => {
    const reading = interpret(words, schema);
    if ("problem" in reading) setProblem(reading);
    else put(reading.question);
  };
  const incomplete = JSON.stringify(question.where).includes('"value":""');
  const examples = examplesFor(schema);
  return <>
    <form className="words" onSubmit={event => { event.preventDefault(); read(text); }}>
      <label htmlFor="question">In your own words</label>
      <div className="row"><input id="question" value={text} maxLength={300} autoComplete="off" placeholder={examples[0]} onChange={event => { setText(event.target.value); setProblem(undefined); }}/>
        <button type="submit" className="button main" disabled={!text.trim()}>Ask</button></div>
      {problem ? <div role="alert" className="problem"><p>{problem.problem}</p>
        {problem.choices?.map(one => <Button key={JSON.stringify(one)} label={inWords(one, schema)} onClick={() => put(one)}/>)}
        {problem.starts?.map(one => <Button key={one} label={one + "…"} onClick={() => { setText(one); setProblem(undefined); document.getElementById("question")?.focus(); }}/>)}</div>
        : <p className="hint">Your words stay in this browser. Only the question below is sent. For example: {examples.map((one, i) => <button key={one} type="button" className="link" onClick={() => { setText(one); read(one); }}>{one}{i < examples.length - 1 ? "," : ""}</button>)}</p>}
    </form>
    <section className="builder" aria-label="Question">
      <div className="fields"><label htmlFor="class">Find</label>
        <select id="class" value={question.type} onChange={event => change({ type: event.target.value, where: [] })}>
          {schema.classes.filter(term => term.records > 0).map(({ item, records }) => <option key={item.id} value={item.id}>{item.label} ({number(records)})</option>)}</select>
        <span>records{question.where.length ? " with" : ""}</span></div>
      <Conditions schema={schema} where={question.where} type={question.type} depth={0} room={LIMITS.conditions - size(question.where)} names={names}
        change={where => change({ ...question, where })}/>
      <p className="meaning"><Icon name="ask"/><span>{inWords(question, schema, names)}</span></p>
      <div className="row"><Button kind="main" icon="search" label="Find records" disabled={incomplete} onClick={() => setAsked(question)}/>
        <details><summary>Show the request</summary><pre>{JSON.stringify({ v: 1, op: "pattern", input: question }, null, 2)}</pre></details></div>
    </section>
    {asked && <Answer key={JSON.stringify(asked)} question={asked} schema={schema} names={names} open={open}/>}
  </>;
}

/** Examples made from this reader's own definitions, so they always work. */
function examplesFor(schema: Schema): string[] {
  const label = (id: string) => schema.classes.find(({ item }) => item.id === id)?.item.label;
  const links = schema.relationships.filter(term => !term.literal && term.links > 0 && term.from.length === 1 && label(term.from[0])).sort((a, b) => b.links - a.links);
  const busy = links.find(term => term.links > 20), rare = links.at(-1);
  return [
    ...busy ? [`Which ${label(busy.from[0])} records have at least 5 ${withNoun(busy.item.label, "link", true)}?`] : [],
    ...rare ? [`Which ${label(rare.from[0])} records have no ${withNoun(rare.item.label, "link", false)}?`] : [],
  ];
}

function Answer({ question, schema, names, open }: { question: Question; schema: Schema; names: Map<string, string>; open: (item: Item) => void }) {
  const { graphs, lookOf } = useData();
  const answer = useAnswer("pattern", { ...question, limit: 50 });
  const matches = answer.all.flatMap(page => page.data?.matches ?? []);
  const links = question.where.filter(isLink);
  const label = (id: string) => schema.relationships.find(({ item }) => item.id === id)?.item.label ?? id;
  return <section className="answer" aria-label="Answer">
    <h2>{answer.last?.total === undefined ? answer.loading ? "Looking…" : matches.length ? "Records that match" : "No answer" : answer.last.total ? plural(answer.last.total, "record") : "No records match"}</h2>
    <p className="hint">{inWords(question, schema, names)}. {!answer.last?.total && answer.last?.complete && "Something that isn't recorded here may still exist at the source."}</p>
    {matches.length > 0 && <table><thead><tr><th scope="col">Record</th>{links.map((one, i) => <th scope="col" key={i}>{label(one.predicate)}</th>)}<th scope="col">Source</th></tr></thead>
      <tbody>{matches.map(({ item, counts }) => <tr key={item.id}><td><span className="named"><Mark look={lookOf(item)} size={24}/>
        <button type="button" className="cell" onClick={() => open(item)}>{item.label}</button></span></td>
        {counts.map((count, i) => <td key={i}>{number(count)}</td>)}<td>{from(graphs, item.graph)}</td></tr>)}</tbody></table>}
    <ListState pages={answer} what="matches"/>
  </section>;
}
