import { useEffect, useRef, useState } from "react";
import type { Item, Reply } from "../contract";
import { Badge, source, whyIncomplete } from "../web/ui";
import { rpc } from "./api";
import { asQuestion, generated, interpret, suggestions, type Intent, type Vocabulary } from "./intents";
import "./questions.css";

type Model = Vocabulary & { snapshot: string; initial: Intent; limited: boolean };
type Props = { openItem: (id: string) => void };
type Result = { reply: Reply<"pattern">; offset: number; pages: { cursor?: string; start: number }[] };

async function options(signal: AbortSignal): Promise<Model | string> {
  const catalog = await rpc("catalog", { limit: 500 }, undefined, signal);
  if (!catalog.data) return whyIncomplete(catalog, "classes");
  const { snapshot, data: { types } } = catalog;
  const terms = await rpc("search", { text: "", category: "relationship", limit: 500 }, snapshot, signal);
  if (!terms.data) return whyIncomplete(terms, "relationships");
  const relationships = terms.data.items;
  if (!types.length || !relationships.length) return "No classes or relationships available.";
  const type = types[0].id;
  const definitions = await rpc("definitions", { id: type, limit: 500 }, snapshot, signal);
  if (!definitions.data) return whyIncomplete(definitions, "definitions");
  const [first] = suggestions(type, definitions.data.facts, relationships);
  const initial: Intent = { type, min: 1, predicate: first?.predicate ?? relationships[0].id,
    direction: first?.direction ?? "out" };
  return { types, relationships, initial, snapshot,
    limited: terms.truncated || catalog.truncated || definitions.truncated };
}

export function Questions({ openItem }: Props) {
  const [model, setModel] = useState<Model | string>();
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    options(signal).then(data => { if (!signal.aborted) setModel(data); })
      .catch(() => { if (!signal.aborted) setModel("Could not load question choices. Reopen this panel to retry."); });
    return () => controller.abort();
  }, []);
  if (!model || typeof model === "string") return <p role="status">{model ?? "Loading definitions…"}</p>;
  return <Editor model={model} openItem={openItem} />;
}

function choices(terms: Item[]) {
  return terms.map(item => <option key={item.id} value={item.id}>{item.label}</option>);
}

function Editor({ model, openItem }: Props & { model: Model }) {
  const [draft, setDraft] = useState(model.initial);
  const [words, setWords] = useState(false);
  const [text, setText] = useState("");
  const [results, setResults] = useState<Result>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [limited, setLimited] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const example = asQuestion(draft.min > 0 ? draft : model.initial, model);
  const approved = Number.isInteger(draft.min) && draft.min > 0 && draft.min <= 1_000_000;
  const intent = words ? interpret(text, model) : approved ? draft : undefined;
  const query = intent && generated(intent);

  function clear() {
    active.current?.abort();
    setBusy(false);
    setResults(undefined);
    setMessage("");
  }

  function edit(changes: Partial<Intent>) {
    clear();
    setDraft({ ...draft, ...changes });
  }

  async function changeClass(type: string) {
    edit({ type, targetType: undefined });
    const job = active.current = new AbortController();
    setBusy(true);
    try {
      const defs = await rpc("definitions", { id: type, limit: 500 }, model.snapshot, job.signal);
      if (job.signal.aborted) return;
      if (!defs.data) return setMessage(whyIncomplete(defs, "definitions"));
      setLimited(defs.truncated);
      const [pair] = suggestions(type, defs.data.facts, model.relationships);
      if (pair) setDraft(previous => ({ ...previous, ...pair }));
    } catch {
      if (!job.signal.aborted) setMessage("No suggested relationship available. Choose one below.");
    } finally {
      if (!job.signal.aborted) setBusy(false);
    }
  }

  async function run(pages: Result["pages"] = [{ start: 0 }]) {
    if (!query) return;
    clear();
    const job = active.current = new AbortController();
    const { cursor, start } = pages[pages.length - 1];
    setBusy(true);
    try {
      const reply = await rpc(query.op, { ...query.input, cursor }, model.snapshot, job.signal);
      if (job.signal.aborted) return;
      if (!reply.data) return setMessage(whyIncomplete(reply, "matches"));
      setResults({ reply, offset: start, pages });
    } catch {
      if (!job.signal.aborted) setMessage("The question could not run. Try again.");
    } finally {
      if (!job.signal.aborted) setBusy(false);
    }
  }

  const reply = results?.reply;
  return <section className="pc-question" aria-label="Ask about connections">
    <div className="pc-question-modes" role="group" aria-label="Question format">
      <button type="button" aria-pressed={!words} onClick={() => {
        if (intent) setDraft(intent);
        clear(); setWords(false);
      }}>Build visually</button>
      <button type="button" aria-pressed={words} onClick={() => {
        if (!words) { clear(); setText(example); setWords(true); }
      }}>Ask in words</button>
    </div>
    <p>Find records connected to a minimum number of distinct neighbours.</p>
    {(model.limited || limited) && <p role="status">Only part of the definitions could be loaded.</p>}
    <form onSubmit={event => { event.preventDefault(); void run(); }}>
      {words ? <>
        <label>Question
          <textarea value={text} autoComplete="off" spellCheck={false} maxLength={240} rows={3}
            aria-describedby="pc-question-guide" onChange={event => { clear(); setText(event.target.value); }} />
        </label>
        <p id="pc-question-guide">Use class and relationship labels from this release.
          Only the matched query leaves this browser.{" "}
          <button type="button" onClick={() => { clear(); setText(example); }}>Use example</button></p>
      </> : <div className="pc-question-fields">
        <label>Find records of type
          <select value={draft.type} onChange={event => void changeClass(event.target.value)}>
            {choices(model.types)}
          </select>
        </label>
        <label>At least this many neighbours
          <input type="number" min={1} max={1_000_000} required value={draft.min || ""}
            onChange={event => edit({ min: Number(event.target.value) })} />
        </label>
        <label>Direction
          <select value={draft.direction} onChange={event =>
            edit({ direction: event.target.value === "in" ? "in" : "out" })}>
            <option value="out">Outgoing →</option>
            <option value="in">Incoming ←</option>
          </select>
        </label>
        <label>Relationship
          <select value={draft.predicate} onChange={event => edit({ predicate: event.target.value })}>
            {choices(model.relationships)}
          </select>
        </label>
        <label>Neighbour type
          <select value={draft.targetType ?? ""} onChange={event => edit({ targetType: event.target.value || undefined })}>
            <option value="">Any type</option>{choices(model.types)}
          </select>
        </label>
      </div>}
      <div className="pc-question-preview" aria-live="polite">
        {query && intent ? <>
          <strong>{asQuestion(intent, model)}</strong>
          <details><summary>Generated query</summary><pre>{JSON.stringify(query, null, 2)}</pre></details>
        </> : words ? "No unique match. Try the example or use the visual builder." :
          "Enter a whole number between 1 and 1,000,000."}
      </div>
      <button className="pc-question-run" type="submit" disabled={!query || busy}>Run question</button>
    </form>
    <div role="status">
      {busy && "Loading…"}{message}
      {results && reply && <p>{reply.stale && "Stale release. "}
        {reply.total === 0 ? "No matching records." :
          `Showing ${results.offset + 1}–${results.offset + reply.returned} of ${reply.total} matches.`}
        {reply.truncated && " " + whyIncomplete(reply, "matches")}</p>}
    </div>
    {results && reply && <>
      {reply.data?.matches.map(({ item, count }) => <button key={item.id} type="button" className="pc-question-match"
        onClick={() => openItem(item.id)}>
        <span><strong>{item.label}</strong><small>{source(reply.graphs, item.graph)}</small></span>
        <Badge kind={item.kind} /><span>{count} {count === 1 ? "neighbour" : "neighbours"} →</span>
      </button>)}
      <div className="pc-question-modes">
        {results.pages.length > 1 && <button type="button"
          onClick={() => void run(results.pages.slice(0, -1))}>Previous</button>}
        {reply.next && <button type="button" onClick={() =>
          void run([...results.pages, { cursor: reply.next, start: results.offset + reply.returned }])}>Next</button>}
      </div>
    </>}
  </section>;
}
