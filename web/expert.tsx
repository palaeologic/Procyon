/** Questions in SPARQL and GraphQL, for people who know these languages, and tokens for their programs. */
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { Item } from "../contract/explorer";
import type { Example, ProgramToken } from "../contract/session";
import { ACCESS_CHANGED, ask, Failed, post } from "./api";
import { useData } from "./data";
import { cell, save } from "./export";
import { Button, Copy } from "./parts";
import { curl, python, SENT, type Language } from "./programs";
import { moment, number, plural, shorten } from "./words";

const NAMES: Record<Language, string> = { sparql: "SPARQL", graphql: "GraphQL" };
/** Rows and characters shown at first, and added each time. Drawing everything at once could take minutes. */
const ROWS = 200;
const TEXT = 100_000;

/** One value in https://www.w3.org/TR/sparql11-results-json/. A statement can be a value too. */
interface Term { type: string; value: string | { subject: Term; predicate: Term; object: Term }; "xml:lang"?: string; datatype?: string }
type Row = Record<string, Term | undefined>;
interface Problem { message: string; line?: number; column?: number }
type Answer =
  | { names: string[]; rows: Row[] }
  | { yes: boolean }
  | { text: string; file: "ttl" | "json" }
  | { problems: Problem[] };
/** `turn` tells one answer from the next. */
type Result = Answer & { language: Language; turn: number };

/** What was written and answered. It lives in the page's memory, for as long as the reader is signed in. */
export function useQueries() {
  const [language, choose] = useState<Language>("sparql");
  const [texts, setTexts] = useState<Record<Language, string>>({ sparql: "", graphql: "" });
  const [state, setState] = useState<"running" | "stopped">();
  const [result, setResult] = useState<Result>();
  const task = useRef<AbortController | undefined>(undefined);
  const turn = useRef(0);
  useEffect(() => () => task.current?.abort(), []);
  return {
    language, choose, text: texts[language], state, result,
    write: (text: string) => setTexts(old => ({ ...old, [language]: text })),
    /** Goes on when the reader looks at another section meanwhile. */
    async run() {
      task.current?.abort();
      const { signal } = task.current = new AbortController();
      setState("running");
      setResult(undefined);
      const answer = await send(language, texts[language], signal).catch((): Answer => ({ problems: [{ message: "That didn't work. Check your connection." }] }));
      if (signal.aborted) return;
      setState(undefined);
      setResult({ ...answer, language, turn: ++turn.current });
    },
    stop() {
      task.current?.abort();
      setState("stopped");
    },
  };
}

/** Unlike other requests, this one may take long, and it is asked again for as long as the server says that it helps. */
async function send(language: Language, query: string, signal: AbortSignal): Promise<Answer> {
  const { path, type } = SENT[language], graphql = language === "graphql";
  const headers = { "content-type": type, accept: graphql ? "application/json" : "application/sparql-results+json, text/turtle" };
  const response = await fetch(path, { method: "POST", headers, signal, body: graphql ? JSON.stringify({ query }) : query });
  const again = Number(response.headers.get("retry-after"));
  if (response.status === 503 && again && again < 10) {
    await new Promise(resolve => setTimeout(resolve, again * 1000));
    return send(language, query, signal);
  }
  if (response.status === 401 || response.status === 404) window.dispatchEvent(new Event(ACCESS_CHANGED));
  if (response.status === 413) return { problems: [{ message: "This query is too long. It can have up to 64 KB." }] };
  const text = await response.text();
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
  const { language, choose, text, write, state, result, run, stop } = queries;
  const area = useRef<HTMLTextAreaElement>(null);
  const [examples, setExamples] = useState<Example[]>([]);
  useEffect(() => {
    const task = new AbortController();
    patiently<Example[]>("/examples", {}, task.signal).then(setExamples, () => { /* Someone who knows the language can do without. */ });
    return () => task.abort();
  }, []);
  /** The browser does the typing, so that undo works. */
  const type = (added: string, from: number, to: number) => {
    area.current!.focus();
    area.current!.setSelectionRange(from, to);
    if (!document.execCommand("insertText", false, added)) write(text.slice(0, from) + added + text.slice(to));
  };
  /** Keeps lines in place while someone types. Tab does what it does everywhere, so the keyboard is never caught in here. */
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const { key, nativeEvent, ctrlKey, metaKey, shiftKey, altKey, currentTarget: { value, selectionStart, selectionEnd } } = event;
    if (nativeEvent.isComposing || key === "Enter" && (shiftKey || altKey)) return;
    const line = value.slice(0, selectionStart).split("\n").at(-1)!, indent = /^ */.exec(line)![0];
    const act = (what: () => void) => { event.preventDefault(); what(); };
    if (key === "Enter" && (ctrlKey || metaKey)) act(() => { if (text.trim()) void run(); });
    else if (key === "Enter" && (indent || /[{(]$/.test(line))) act(() => type("\n" + indent + (/[{(]$/.test(line) ? "  " : ""), selectionStart, selectionEnd));
    else if (key === "}" && indent.length >= 2 && indent === line) act(() => type("}", selectionStart - 2, selectionEnd));
  };
  const goTo = ({ line = 1, column = 1 }: Problem) => {
    const place = text.split("\n").slice(0, line - 1).join("\n").length + (line > 1 ? 1 : 0) + column - 1;
    area.current!.focus();
    area.current!.setSelectionRange(place, place + 1);
  };
  const shown = result?.language === language ? result : undefined, mine = examples.filter(one => one.language === language);
  return <main className="page" id="main">
    <h1>Query</h1>
    <p className="lead">Ask in SPARQL or GraphQL. The answer only covers data you can see, and no query can change anything.</p>
    <div className="stack">
      <div className="switch" role="group" aria-label="Language">{(["sparql", "graphql"] as const).map(one => <Button key={one} label={NAMES[one]} pressed={language === one} onClick={() => choose(one)}/>)}</div>
      {mine.length > 0 && <div><p>Write a query, or start from one of these. They are made from your own data, so they always have an answer.</p>
        <ul className="starts">{mine.map(({ title, query }) => <li key={title}><button type="button" className="link" onClick={() => type(query, 0, text.length)}>{title}</button></li>)}</ul></div>}
      <label htmlFor="query">{NAMES[language]} query</label>
      <textarea key={language} ref={area} id="query" value={text} spellCheck={false} autoCapitalize="off" autoComplete="off" aria-describedby="keys" onChange={event => write(event.target.value)} onKeyDown={onKeyDown}/>
      <div className="row"><Button kind="main" label="Run" disabled={!text.trim()} onClick={() => void run()}/>
        {state === "running" && <Button label="Stop" onClick={() => { stop(); area.current!.focus(); }}/>}
        <span className="hint" id="keys">Ctrl+Enter runs it too. Your query stays in this page and is never stored.</span></div>
    </div>
    <section className="stack" aria-label="Answer">
      <div role="status">{state ? <p className={state === "running" ? "loading" : undefined}>{state === "running" ? "Running…" : "Stopped."}</p> : shown && !("problems" in shown) && <h2>{summary(shown)}</h2>}</div>
      {shown && <Shown key={shown.turn} result={shown} open={open} goTo={goTo}/>}
    </section>
    <Programs language={language} query={text.trim() ? text : mine[0]?.query ?? ""}/>
  </main>;
}
const summary = (answer: Answer) => "rows" in answer ? answer.rows.length ? plural(answer.rows.length, "row") : "No rows" : "yes" in answer ? answer.yes ? "Yes" : "No" : "Answer";

function Shown({ result, open, goTo }: { result: Result; open: (item: Item) => void; goTo: (problem: Problem) => void }) {
  const { can, session: { notice } } = useData();
  const [parts, setParts] = useState(1);
  if ("yes" in result) return null;
  if ("problems" in result) {
    return <div role="alert" className="problem">{result.problems.map((one, i) => <div key={i}><p>{one.message}</p>{one.line && <Button label={`Go to line ${one.line}, column ${one.column}`} onClick={() => goTo(one)}/>}</div>)}</div>;
  }
  const table = "rows" in result, whole = table ? result.rows.length : result.text.length;
  const cut = table ? Math.min(parts * ROWS, whole) : parts * TEXT >= whole ? whole : result.text.lastIndexOf("\n", parts * TEXT) + 1 || parts * TEXT;
  return <>
    {can("export") && <div className="row">{filesOf(result, notice).map(([name, ending, type, text]) =>
      <Button key={name} icon="save" label={"Download as " + name} onClick={() => save("procyon-query." + ending, type, text())}/>)}</div>}
    {!table ? <Text text={result.text.slice(0, cut)} file={result.file} open={open}/> : whole > 0 && <div className="rows" role="region" aria-label="Rows" tabIndex={0}><table>
      <thead><tr>{result.names.map(name => <th key={name} scope="col">{name}</th>)}</tr></thead>
      {Array.from({ length: Math.ceil(cut / ROWS) }, (_, i) => <Rows key={i} names={result.names} rows={result.rows.slice(i * ROWS, (i + 1) * ROWS)} open={open}/>)}</table></div>}
    {cut < whole && <div className="list-state" role="status"><span>{table ? `Showing the first ${number(cut)} of ${number(whole)} rows` : "Showing the first part"}</span><Button label="Show more" onClick={() => setParts(parts + 1)}/></div>}
  </>;
}

function Rows({ names, rows, open }: { names: string[]; rows: Row[]; open: (item: Item) => void }) {
  const items = useItems(rows.flatMap(row => names.map(name => row[name])).filter(term => term?.type === "uri").map(term => term!.value as string));
  return <tbody>{rows.map((row, i) => <tr key={i}>{names.map(name => {
    const term = row[name], item = term?.type === "uri" ? items.get(term.value as string) : undefined;
    const kind = term?.["xml:lang"] ?? term?.datatype?.replace(/^.*[#/]/, "");
    if (item) return <td key={name}><button type="button" className="cell" onClick={() => open(item)}>{item.label}</button><br/><small>{written(term!)}</small></td>;
    return <td key={name}>{term && shorten(written(term), 500)}{kind && <small> {kind}</small>}</td>;
  })}</tr>)}</tbody>;
}

/** A graph or JSON, with a button on everything in it that Explore can show. */
function Text({ text, file, open }: { text: string; file: "ttl" | "json"; open: (item: Item) => void }) {
  const [missing, setMissing] = useState(false);
  // A quote inside a text is always escaped in JSON, so this finds real fields called `id` and nothing else.
  const parts = text.split(file === "json" ? /(?<="id": ")([\w-]{1,64})(?=")/ : /(?<=<)([^<>"\s]+)(?=>)/);
  const items = useItems(file === "json" ? [] : parts.filter((_, i) => i % 2));
  const show = (part: string) => file === "ttl" ? open(items.get(part)!)
    : void ask("describe", { id: part, limit: 1 }).then(({ data }) => data ? open(data.item) : setMissing(true), () => setMissing(true));
  return <>{missing && <p role="alert" className="problem">That record isn't available.</p>}
    <pre>{parts.map((part, i) => i % 2 && (file === "json" || items.has(part)) ? <button key={i} type="button" className="link" title="Open in Explore" onClick={() => show(part)}>{part}</button> : part)}</pre></>;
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

/** The token is gone from the page as soon as the reader goes to another section. */
function Programs({ language, query }: { language: Language; query: string }) {
  const [made, setMade] = useState<ProgramToken>();
  const [failed, setFailed] = useState(false);
  const example = (name: string, text: string) => <details><summary>Example with {name}</summary><pre>{text}</pre><Copy text={text} label="Copy"/></details>;
  return <section className="stack">
    <h2>Ask from a program</h2>
    <p>A program needs a token. With it, the program asks as you: it sees what you can see at that moment, and can do nothing but ask.</p>
    <Button label="Create a token" onClick={() => {
      setFailed(false);
      post<ProgramToken>("/token").then(setMade, () => setFailed(true));
    }}/>
    {failed && <p role="alert" className="problem">Couldn't create a token. Try again in a moment.</p>}
    <div className="token" role="status">{made && <><label>Your new token<input readOnly value={made.token} onFocus={event => event.currentTarget.select()}/></label><Copy text={made.token} label="Copy the token"/>
      <p>You can only see it now. It works until {moment(new Date(made.until).toISOString())}, or until you sign out. Keep it as secret as a password. You can have five at a time, and one more ends the oldest.</p></>}</div>
    {query && <>{example("curl", curl(language, query, location.origin))}{example("Python", python(language, query, location.origin))}
      <p className="hint">Both read the token from a variable, so that it isn't kept in the history of your terminal. To set it, type <code>read -rs PROCYON_TOKEN && export PROCYON_TOKEN</code>, press Enter, paste the token and press Enter again. Nothing appears while you do that. Without the variable, Python asks for the token.</p></>}
  </section>;
}
