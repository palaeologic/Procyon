import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { Fact, Filters, Inputs, Item, Proof, Reply } from "../contract/explorer";
import type { Layout, View } from "../contract/session";
import { ask as askServer } from "./api";
import { useData } from "./data";
import { explain, plural } from "./words";
import * as change from "./workspace";
import { contents, isItem, keyOf, toView, type Ask, type Plan, type Workspace } from "./workspace";
import type { Position } from "./layout";

export type Selection =
  | { kind: "item"; item: Item }
  | { kind: "fact"; fact: Fact }
  | { kind: "why"; fact: Fact }
  | { kind: "path"; from: Item; to: Item; facts: Fact[] };

const DEPTH = 50;

/** The reader's exploration: what is on the canvas, what is selected, and every way to change it. */
export function useExplorerState() {
  const { snapshot, noticeOutdated, update: updateData } = useData();
  const [{ work, past, future }, setLine] = useState<{ work?: Workspace; past: Workspace[]; future: Workspace[] }>({ past: [], future: [] });
  const [{ selection, trail }, setSelected] = useState<{ selection?: Selection; trail: Selection[] }>({ trail: [] });
  const [table, setTable] = useState(false);
  const [filters, setFilters] = useState<Filters>({});
  const [busy, setBusy] = useState<string>();
  const [message, setMessage] = useState<string>();
  const task = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => task.current?.abort(), []);

  const show = useCallback((next: Selection) => { setSelected({ selection: next, trail: [] }); setMessage(undefined); }, []);
  /** Follows a link inside the details, so the reader can come back. */
  const follow = useCallback((next: Selection) =>
    setSelected(old => ({ selection: next, trail: old.selection ? [...old.trail.slice(-20), old.selection] : [] })), []);
  const back = useCallback(() => setSelected(old => ({ selection: old.trail.at(-1) ?? old.selection, trail: old.trail.slice(0, -1) })), []);

  const commit = useCallback((next: Workspace) => {
    setLine(old => old.work === next ? old : { work: next, past: old.work ? [...old.past.slice(-DEPTH), old.work] : [], future: [] });
  }, []);
  const travel = useCallback((forward: boolean) => setLine(old => {
    const next = (forward ? old.future : old.past).at(-1);
    if (!next || !old.work) return old;
    return forward ? { work: next, past: [...old.past, old.work], future: old.future.slice(0, -1) }
      : { work: next, past: old.past.slice(0, -1), future: [...old.future, old.work] };
  }), []);

  /** One thing at a time. Starting another, or cancelling, ends the one before it. */
  const run = useCallback(async (what: string, work: (ask: Ask, signal: AbortSignal) => Promise<void>) => {
    task.current?.abort();
    const current = task.current = new AbortController();
    setBusy(what);
    setMessage(undefined);
    const ask: Ask = async (op, input) => {
      const reply = await askServer(op, input, snapshot, current.signal);
      if (reply.reason === "expired") noticeOutdated();
      return reply;
    };
    try {
      await work(ask, current.signal);
    } catch {
      if (!current.signal.aborted) setMessage("That didn't work. Check your connection and try again.");
    } finally {
      if (task.current === current) setBusy(undefined);
    }
  }, [snapshot, noticeOutdated]);
  const dismiss = useCallback(() => setMessage(undefined), []);
  const cancel = useCallback(() => { task.current?.abort(); setBusy(undefined); }, []);

  const openView = useCallback((view: View) => run("Opening the view", async (ask, signal) => {
    const result = await change.replay(view, ask);
    if (signal.aborted) return;
    if (!("seed" in result)) return setMessage(explain(result as Reply, "this record"));
    setTable(view.table);
    commit(result);
    show({ kind: "item", item: result.seed });
  }), [run, commit, show]);

  const openItem = useCallback((item: Item) => {
    if (item.category === "entity") {
      setLine(old => {
        const present = old.work && contents(old.work).items.some(({ id }) => id === item.id);
        return present ? old : { work: change.start(item, old.work?.layout), past: old.work ? [...old.past.slice(-DEPTH), old.work] : [], future: [] };
      });
    }
    show({ kind: "item", item });
  }, [show]);

  const actions = useMemo(() => {
    const edit = (apply: (work: Workspace) => Workspace) => { if (work) commit(apply(work)); };
    return {
      expand: (plan: Plan) => run("Loading links", async (ask, signal) => {
        if (!work) return;
        const before = work.expansions.find(one => keyOf(one.plan) === keyOf(plan));
        const reply = await ask("expand", { ...plan, cursor: before?.next });
        if (signal.aborted) return;
        if (!reply.data) return setMessage(explain(reply, "links"));
        const next = change.expand(work, plan, reply);
        commit(next);
        const added = contents(next).items.length - contents(work).items.length;
        const left = reply.total === undefined ? 0 : reply.total - next.expansions.at(-1)!.shown;
        setMessage(`${added ? `Added ${plural(added, "record")}.` : "Everything here was already on the canvas."}${left ? ` ${plural(left, "more", "more")} to show.` : ""}`);
      }),
      collapse: (plan: Plan) => edit(old => change.collapse(old, plan)),
      hide: (id: string) => { edit(old => change.hide(old, id)); if (work) show({ kind: "item", item: work.seed }); },
      move: (id: string, position: Position) => edit(old => change.move(old, id, position)),
      relayout: (layout: Layout) => edit(old => change.relayout(old, layout)),
      startFrom: (item: Item) => { commit(change.start(item, work?.layout)); show({ kind: "item", item }); },
      showEvidence: (conclusion: Fact, proof: Proof, premise: Fact) => {
        edit(old => change.showEvidence(old, conclusion.id, proof.premises));
        setTable(false);
        follow(isItem(premise.object) ? { kind: "fact", fact: premise } : { kind: "item", item: premise.subject });
      },
      findPath: (input: Inputs["path"], pick = 0) => run("Looking for a path", async (ask, signal) => {
        if (!work) return;
        const reply = await ask("path", input);
        if (signal.aborted) return;
        if (!reply.data) return setMessage(explain(reply, "paths"));
        const facts = reply.data.paths[pick];
        if (!facts) return setMessage(`No path of ${plural(input.hops, "link")} or fewer connects these two records in the data you can see.`);
        commit(change.showPath(work, input, facts));
        const end = (id: string) => facts.flatMap(({ subject, object }) => [subject, object as Item]).find(item => item.id === id)!;
        show({ kind: "path", from: end(input.from), to: end(input.to), facts });
        const others = reply.data.paths.length - 1;
        setMessage(`Found a path of ${plural(facts.length, "link")}.${others ? ` ${others}${reply.truncated ? " or more" : ""} ${others === 1 ? "other is" : "others are"} just as short.` : ""}`);
      }),
    };
  }, [work, commit, run, show, follow]);

  /** Moves to the newest data and repeats the same steps on it. */
  const [resuming, setResuming] = useState<View>();
  const update = useCallback(() => {
    if (work) setResuming(toView(work, table));
    updateData();
  }, [work, table, updateData]);
  const settled = useRef(snapshot);
  useEffect(() => {
    if (!snapshot || snapshot === settled.current) return;
    settled.current = snapshot;
    if (!resuming) return;
    setResuming(undefined);
    setLine({ past: [], future: [] });
    void openView(resuming);
  }, [snapshot, resuming, openView]);

  return {
    work, selection, canGoBack: trail.length > 0, table, filters, busy, message, canUndo: past.length > 0, canRedo: future.length > 0,
    show, follow, back, setTable, setFilters, openItem, openView, cancel, update, dismiss,
    undo: () => travel(false), redo: () => travel(true), ...actions,
  };
}
export type Explorer = ReturnType<typeof useExplorerState>;
export const ExplorerContext = createContext<Explorer | undefined>(undefined);
export const useExplorer = () => useContext(ExplorerContext)!;
