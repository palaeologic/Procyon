/** Questions in SPARQL and GraphQL, for people who know these languages, and tokens for their programs. */
import { Fragment, memo, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { Item } from "../contract/explorer";
import type { Example, ProgramToken } from "../contract/session";
import { ACCESS_CHANGED, ask, Failed, post } from "./api";
import { useData } from "./data";
import { Editor, goTo, insert, type Place } from "./editor";
import { cell, save } from "./export";
import { paint } from "./paint";
import { PaneBody } from "./pane";
import { Button, Copy, Dialog } from "./parts";
import { curl, python, SENT, type Language } from "./programs";
import { moment, number, plural, shorten } from "./words";
import "./questions.css";

const NAMES: Record<Language, string> = { sparql: "SPARQL", graphql: "GraphQL" };
/** Rows and characters shown at first, and added each time. Drawing everything at once could take minutes. */
const ROWS = 200;
const TEXT = 100_000;

/** One value in https://www.w3.org/TR/sparql11-results-json/. A statement can be a value too. */
interface Term { type: string; value: string | { subject: Term; predicate: Term; object: Term }; "xml:lang"?: string; datatype?: string }
type Row = Record<string, Term | undefined>;
type Problem = Place & { message: string };
type Answer =
  | { names: string[]; rows: Row[] }
  | { yes: boolean }
  | { text: string; file: "ttl" | "json" }
  | { problems: Problem[] };
/** `asked` is the query as it was then, `took` how many milliseconds it took, and `turn` tells one answer from the next. */
type Result = Answer & { language: Language; asked: string; took: number; turn: number };

/** What was written and answered. It lives in the page's memory, for as long as the reader is signed in. */
export function useQueries() {
  const [language, choose] = useState<Language>("sparql");
  const [texts, setTexts] = useState<Record<Language, string>>({ sparql: "", graphql: "" });
  const [state, setState] = useState<"running" | "stopped">();
  const [result, setResult] = useState<Result>();
  /** How many parts of a long answer are on screen. */
  const [parts, setParts] = useState(1);
  const task = useRef<AbortController | undefined>(undefined);
  const turn = useRef(0);
  useEffect(() => () => task.current?.abort(), []);
  return {
    language, choose, text: texts[language], state, result, parts, setParts,
    write: (text: string) => setTexts(old => ({ ...old, [language]: text })),
    /** Goes on when the reader looks at another section meanwhile. */
    async run(query = texts[language]) {
      if (!query.trim()) return;
      task.current?.abort();
      const { signal } = task.current = new AbortController();
      setState("running");
      setResult(undefined);
      setParts(1);
      const answer = await send(language, query, signal).catch(() => ({ problems: [{ message: "That didn't work. Check your connection." }], took: 0 }));
      if (signal.aborted) return;
      setState(undefined);
      setResult({ ...answer, language, asked: query, turn: ++turn.current });
    },
    stop() {
      task.current?.abort();
      setState("stopped");
    },
  };
}

/** Unlike other requests, this one may take long, and it is asked again for as long as the server says that it helps. Only the last time counts for `took`. */
async function send(language: Language, query: string, signal: AbortSignal): Promise<Answer & { took: number }> {
  const { path, type } = SENT[language], graphql = language === "graphql", start = performance.now();
  const headers = { "content-type": type, accept: graphql ? "application/json" : "application/sparql-results+json, text/turtle" };
  const response = await fetch(path, { method: "POST", headers, signal, body: graphql ? JSON.stringify({ query }) : query });
  const again = Number(response.headers.get("retry-after"));
  if (response.status === 503 && again && again < 10) {
    await new Promise(resolve => setTimeout(resolve, again * 1000));
    return send(language, query, signal);
  }
  if (response.status === 401 || response.status === 404) window.dispatchEvent(new Event(ACCESS_CHANGED));
  const text = await response.text();
  return { ...read(response, text, graphql), took: performance.now() - start };
}

function read(response: Response, text: string, graphql: boolean): Answer {
  if (response.status === 413) return { problems: [{ message: "This query is too long. It can have up to 64 KB." }] };
  if (response.headers.get("content-type")?.startsWith("text/turtle")) return { text, file: "ttl" };
  const value = JSON.parse(text) as {
    error?: string; line?: number; column?: number; errors?: { message: string; locations?: { line: number; column: number }[] }[];
    data: unknown; boolean?: boolean; head: { vars: string[] }; results: { bindings: Row[] };
  };
  if (value.errors) return { problems: value.errors.map(({ message, locations }) => ({ message, ...locations?.[0] })) };
  if (value.error) return { problems: [{ message: value.error, line: value.line, column: value.column }] };
  if (graphql) return { text: JSON.stringify(value.data, null, 2) + "\n", file: "json" };
  return value.boolean === undefined ? { names: value.head.vars, rows: value.results.bindings } : { yes: value.boolean };
}

export function Expert({ queries, open }: { queries: ReturnType<typeof useQueries>; open: (item: Item) => void }) {
  const { language, choose, text, write, state, result, parts, setParts, run, stop } = queries;
  const area = useRef<HTMLTextAreaElement>(null), answer = useRef<HTMLElement>(null);
  const [examples, setExamples] = useState<Example[]>([]);
  const [programs, setPrograms] = useState(false);
  useEffect(() => {
    const task = new AbortController();
    patiently<Example[]>("/examples", {}, task.signal).then(setExamples, () => { /* Someone who knows the language can do without. */ });
    return () => task.abort();
  }, []);
  const empty = !text.trim(), mine = examples.filter(one => one.language === language);
  // Whoever empties the field starts anew. An undo brings the query back, and its answer with it.
  const shown = !state && !empty && result?.language === language ? result : undefined;
  // As soon as someone changes the query, the place of a mistake may be another one.
  const mistakes = shown && "problems" in shown && shown.asked === text ? shown.problems : [];
  const start = ({ query }: Example) => {
    insert(area, query);
    // On a phone the keyboard would cover the answer.
    if (matchMedia("(pointer: coarse)").matches) area.current!.blur();
    void run(query);
  };
  // Where the answer is below the query, the page scrolls to it.
  useEffect(() => { if (state === "running" || shown) answer.current!.scrollIntoView({ block: "nearest" }); }, [state, shown]);
  return <main className="split" id="main">
    <h1 className="unseen">Query</h1>
    <section className="pane" aria-label="Your query">
      <div className="pane-head">
        <div className="switch" role="group" aria-label="Language">{(["sparql", "graphql"] as const).map(one => <Button key={one} label={NAMES[one]} pressed={language === one} onClick={() => choose(one)}/>)}</div>
        {!empty && mine.length > 0 && <select className="menu" aria-label="Examples" value="" onChange={event => start(mine[Number(event.target.value)])}>
          <option value="" disabled>Examples</option>{mine.map(({ title }, i) => <option key={title} value={i}>{title}</option>)}</select>}
        <span className="spacer"/>
        <Button kind="main" icon="run" label="Run" disabled={empty} onClick={() => void run()}/>
      </div>
      <Editor area={area} label={NAMES[language] + " query"} language={language} text={text} write={write} run={() => void run()} mistakes={mistakes} hint="keys"/>
      <div className="pane-foot"><p className="hint" id="keys">Ctrl+Enter runs it too. Your query is never stored.</p>
        <Button icon="code" label="Ask from a program" kind="text" onClick={() => setPrograms(true)}/></div>
    </section>
    {empty && !state ? <Beginning examples={mine} start={start}/> : <section className="pane" aria-label="Answer" ref={answer}>
      <div className="pane-head">
        <div role="status">{state === "running" ? <p className="loading">Running…</p> : state ? <p>Stopped.</p> : !shown ? <p className="hint">Run the query to see its answer here.</p>
          : <><h2>{summary(shown)}</h2><span className="hint">{!("problems" in shown) && ` in ${plural(Math.max(Math.round(shown.took / 10) / 100, 0.01), "second")}`}{shown.asked !== text && ", before your last change"}</span></>}</div>
        {state === "running" && <Button label="Stop" onClick={() => { stop(); area.current!.focus(); }}/>}
        {shown && <Files result={shown}/>}
      </div>
      {shown && <Shown key={shown.turn} result={shown} parts={parts} setParts={setParts} open={open} area={area}/>}
    </section>}
    {programs && <Programs language={language} query={empty ? mine[0]?.query ?? "" : text} close={() => setPrograms(false)}/>}
  </main>;
}
const summary = (answer: Answer) => "rows" in answer ? answer.rows.length ? plural(answer.rows.length, "row") : "No rows" : "yes" in answer ? answer.yes ? "Yes" : "No" : "problems" in answer ? "No answer" : "Answer";

/** Before there is a query, examples stand where its answer will be. */
function Beginning({ examples, start }: { examples: Example[]; start: (example: Example) => void }) {
  return <section className="pane beginning-query" aria-label="Examples">
    {examples.length > 0 && <><h2>Start with an example</h2>
      <p className="lead">They are made from your own data, so they always have an answer. Change them as you like.</p>
      <ul>{examples.map(example => <li key={example.title}><button type="button" onClick={() => start(example)}><b>{example.title}</b><span>{example.about}</span></button></li>)}</ul></>}
    <p className="hint">An answer only covers data you can see, and no query can change anything.</p>
  </section>;
}

/** It can be long, so it isn't drawn again while someone types beside it. */
const Shown = memo(function Shown({ result, parts, setParts, open, area }: { result: Result; parts: number; setParts: (parts: number) => void; open: (item: Item) => void; area: RefObject<HTMLTextAreaElement | null> }) {
  if ("yes" in result) return null;
  if ("problems" in result) {
    return <div role="alert" className="problems">{result.problems.map((one, i) => <div key={i}><p>{one.message}</p>{one.line && <Button label={`Go to line ${one.line}, column ${one.column}`} onClick={() => goTo(area, one)}/>}</div>)}</div>;
  }
  const table = "rows" in result, whole = table ? result.rows.length : result.text.length;
  const cut = table ? Math.min(parts * ROWS, whole) : parts * TEXT >= whole ? whole : result.text.lastIndexOf("\n", parts * TEXT) + 1 || parts * TEXT;
  return <>
    {whole > 0 && <PaneBody answer={result} label={table ? "Rows" : "Text"}>{!table ? <Text text={result.text.slice(0, cut)} file={result.file} open={open}/> : <table className="wide numbered">
      <thead><tr>{result.names.map(name => <th key={name} scope="col">{name}</th>)}</tr></thead>
      {Array.from({ length: Math.ceil(cut / ROWS) }, (_, i) => <Rows key={i} names={result.names} rows={result.rows.slice(i * ROWS, (i + 1) * ROWS)} open={open}/>)}</table>}</PaneBody>}
    {cut < whole && <div className="pane-foot" role="status"><span>{table ? `Showing the first ${number(cut)} of ${number(whole)} rows` : "Showing the first part"}</span><Button label="Show more" onClick={() => setParts(parts + 1)}/></div>}
  </>;
});

function Files({ result }: { result: Result }) {
  const { can, session: { notice } } = useData();
  if (!can("export") || "yes" in result || "problems" in result) return null;
  return filesOf(result, notice).map(([name, ending, type, text]) =>
    <Button key={name} icon="save" label={"Download as " + name} hideLabel onClick={() => save("procyon-query." + ending, type, text())}>{name}</Button>);
}

/** A number, a date, true and false show by themselves what they are. */
const EVIDENT = /#(?:integer|decimal|double|float|boolean|date|dateTime)$/;
function Rows({ names, rows, open }: { names: string[]; rows: Row[]; open: (item: Item) => void }) {
  const { apart } = useData();
  const items = useItems(rows.flatMap(row => names.map(name => row[name])).filter(term => term?.type === "uri").map(term => term!.value as string));
  return <tbody>{rows.map((row, i) => <tr key={i}>{names.map(name => {
    const term = row[name], item = term?.type === "uri" ? items.get(term.value as string) : undefined;
    const kind = term?.["xml:lang"] ?? (EVIDENT.test(term?.datatype ?? "") ? undefined : term?.datatype?.replace(/^.*[#/]/, ""));
    if (item) return <td key={name} className="address"><button type="button" className="cell" onClick={() => open(item)}>{item.label}</button>{item.category === "class" && apart(item) && <small> {apart(item)}</small>}<br/><small>{address(written(term!))}</small></td>;
    return <td key={name} className={term?.type === "uri" ? "address" : undefined}>{term && address(shorten(written(term), 500))}{kind && <small> {kind}</small>}</td>;
  })}</tr>)}</tbody>;
}

/** An address breaks between its parts, so that the last one can be read in one piece. */
const address = (text: string) => /^(?:https?|urn):/.test(text) ? text.split(/(?<=[/#:])/).map((part, i) => <Fragment key={i}>{part}<wbr/></Fragment>) : text;

/** A graph or JSON, with a button on everything in it that Explore can show. */
function Text({ text, file, open }: { text: string; file: "ttl" | "json"; open: (item: Item) => void }) {
  const [missing, setMissing] = useState(false);
  const lines = useMemo(() => paint(text, file), [text, file]);
  const items = useItems(file === "json" ? [] : lines.flat().flatMap(([part]) => part.startsWith("<") ? part.slice(1, -1) : []));
  const show = (part: string) => file === "ttl" ? open(items.get(part)!)
    : void ask("describe", { id: part, limit: 1 }).then(({ data }) => data ? open(data.item) : setMissing(true), () => setMissing(true));
  /** What is between the quotes of a field called `id`, or between the brackets of an address. */
  const isRecord = (part: string, field?: string) => file === "json" ? field === '"id"' && /^"[\w-]{1,64}"$/.test(part) : part.startsWith("<") && items.has(part.slice(1, -1));
  return <>{missing && <p role="alert" className="problem">That record isn't available.</p>}
    <pre>{lines.map((pieces, i) => <Fragment key={i}>{pieces.map(([part, paint], at) => {
      const inside = part.slice(1, -1);
      return !paint ? part : <span key={at} className={"paint-" + paint}>{isRecord(part, pieces[at - 2]?.[0])
        ? <>{part[0]}<button type="button" className="link" title="Open in Explore" onClick={() => show(inside)}>{inside}</button>{part.at(-1)}</> : part}</span>;
    })}{"\n"}</Fragment>)}</pre></>;
}

const written = ({ type, value }: Term): string => typeof value === "string" ? (type === "bnode" ? "_:" : "") + value
  : `<<( ${[value.subject, value.predicate, value.object].map(written).join(" ")} )>>`;
/** The whole answer as files, each with the notice that belongs into every export. */
function filesOf(result: Extract<Answer, { rows: unknown } | { text: string }>, notice?: string): [name: string, ending: string, type: string, text: () => string][] {
  const json = (value: object) => () => JSON.stringify({ notice, ...value }, null, 2) + "\n";
  if ("text" in result) {
    return result.file === "json" ? [["JSON", "json", "application/json", json({ data: JSON.parse(result.text) as unknown })]]
      : [["Turtle", "ttl", "text/turtle", () => (notice ? `# ${notice.replace(/\s+/g, " ")}\n` : "") + result.text]];
  }
  const { names, rows } = result;
  // Numbers stay numbers, also negative ones. Everything else is made safe for a spreadsheet.
  const csv = () => [names, ...rows.map(row => names.map(name => row[name] ? written(row[name]) : "")), ...notice ? [[notice]] : []]
    .map(line => line.map(one => /^-?\d+(\.\d+)?$/.test(one) ? one : cell(one)).join(",") + "\r\n").join("");
  return [["CSV", "csv", "text/csv", csv], ["JSON", "json", "application/json", json({ head: { vars: names }, results: { bindings: rows } })]];
}

/** What this reader can open in Explore, by its address. The others stay addresses. */
function useItems(iris: string[]): Map<string, Item> {
  const [items, setItems] = useState(new Map<string, Item>());
  const wanted = [...new Set(iris)].join("\n");
  useEffect(() => {
    const task = new AbortController(), left = wanted.split("\n").filter(iri => iri && iri.length <= 2048);
    void (async () => {
      while (left.length) {
        // As many as one request may name, and as fit into its size.
        let size = 0;
        const fits = left.findIndex((iri, i) => (size += new Blob([iri]).size + 3) > 60_000 || i === 500);
        const found = await patiently<Record<string, Item>>("/items", { iris: left.splice(0, fits < 0 ? left.length : Math.max(fits, 1)) }, task.signal);
        setItems(old => new Map([...old, ...Object.entries(found)]));
      }
    })().catch(() => { /* They can still be read. */ });
    return () => task.abort();
  }, [wanted]);
  return items;
}

/** Asks again while the server is busy or still getting things ready. */
async function patiently<T>(path: string, input: unknown, signal: AbortSignal): Promise<T> {
  for (let left = 10; ; left--) {
    try { return await post<T>(path, input, signal); } catch (error) {
      if (!(error instanceof Failed) || error.status !== 503 || !left) throw error;
    }
    await new Promise(resolve => setTimeout(resolve, 1500));
  }
}

/** The token is gone as soon as this is closed. */
function Programs({ language, query, close }: { language: Language; query: string; close: () => void }) {
  const [made, setMade] = useState<ProgramToken>();
  const [failed, setFailed] = useState(false);
  const example = (name: string, text: string) => <details><summary>Example with {name}</summary><pre>{text}</pre><Copy text={text} label="Copy"/></details>;
  return <Dialog title="Ask from a program" onClose={close} wide>
    <p>A program needs a token. With it, the program asks as you: it sees what you can see at that moment, and can do nothing but ask.</p>
    <p className="row"><Button kind="main" label="Create a token" onClick={() => {
      setFailed(false);
      post<ProgramToken>("/token").then(setMade, () => setFailed(true));
    }}/></p>
    {failed && <p role="alert" className="problem">Couldn't create a token. Try again in a moment.</p>}
    <div className="token" role="status">{made && <><label>Your new token<input readOnly value={made.token} onFocus={event => event.currentTarget.select()}/></label><Copy text={made.token} label="Copy the token"/>
      <p>You can only see it now. It works until {moment(new Date(made.until).toISOString())}, or until you sign out. Keep it as secret as a password. You can have five at a time, and one more ends the oldest.</p></>}</div>
    {query && <>{example("curl", curl(language, query, location.origin))}{example("Python", python(language, query, location.origin))}
      <p className="hint">Both read the token from a variable, so that it isn't kept in the history of your terminal. To set it, type <code>read -rs PROCYON_TOKEN && export PROCYON_TOKEN</code>, press Enter, paste the token and press Enter again. Nothing appears while you do that. Without the variable, Python asks for the token.</p></>}
  </Dialog>;
}
