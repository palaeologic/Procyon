import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { LIMITS, type Fact, type Filters, type Inputs, type Item, type Proof, type Reply } from "../contract/explorer";
import type { Layout, View } from "../contract/session";
import { ask as askServer } from "./api";
import { useData } from "./data";
import { explain, number, plural } from "./words";
import * as change from "./workspace";
import { contents, isItem, opened, roomFor, toView, type Ask, type Path, type Plan, type Shown, type Workspace } from "./workspace";
import type { Position } from "./layout";

export type Selection =
  | { kind: "item"; item: Item }
  | { kind: "fact"; fact: Fact }
  | { kind: "why"; fact: Fact }
  | { kind: "path"; path: Path };

/** What just happened, and what to do next when there is something to do. */
export interface Message {
  text: string;
  action?: { label: string; act: () => void };
  /** It goes away by itself, although there is something to do. */
  passing?: boolean;
  /** The graph shows it already, so it is only said to people who can't see that. */
  seen?: boolean;
}

class Unanswered extends Error {
  constructor(readonly reply: Reply) {
    super("No answer");
  }
}
const DEPTH = 50;

/** The reader's exploration: what is on the canvas, what is selected, and every way to change it. */
export function useExplorerState() {
  const { snapshot, noticeOutdated, update: updateData } = useData();
  const [{ work, past, future }, setLine] = useState<{ work?: Workspace; past: Workspace[]; future: Workspace[] }>({ past: [], future: [] });
  const [{ selection, trail }, setSelected] = useState<{ selection?: Selection; trail: Selection[] }>({ trail: [] });
  const [shown, setShown] = useState<Shown>("graph");
  const [filters, setFilters] = useState<Filters>({});
  const [busy, setBusy] = useState<string>();
  const [message, setMessage] = useState<Message>();
  const task = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => task.current?.abort(), []);

  const show = useCallback((next: Selection) => { setSelected({ selection: next, trail: [] }); setMessage(undefined); }, []);
  /** Follows a link inside the details, so the reader can come back. */
  const follow = useCallback((next: Selection) =>
    setSelected(old => ({ selection: next, trail: old.selection ? [...old.trail.slice(-20), old.selection] : [] })), []);
  const close = useCallback(() => setSelected({ trail: [] }), []);
  const back = useCallback(() => setSelected(old => ({ selection: old.trail.at(-1) ?? old.selection, trail: old.trail.slice(0, -1) })), []);

  /** `same` continues the last change instead of making another, so one undo takes back both. */
  const commit = useCallback((next: Workspace, same = false) => {
    setMessage(undefined);
    setLine(old => old.work === next ? old : { work: next, past: !old.work ? [] : same ? old.past : [...old.past.slice(-DEPTH), old.work], future: [] });
  }, []);
  const travel = useCallback((forward: boolean) => {
    setMessage(undefined);
    setLine(old => {
      const next = (forward ? old.future : old.past).at(-1), here = old.work ? [old.work] : [];
      if (!next) return old;
      return forward ? { work: next, past: [...old.past, ...here], future: old.future.slice(0, -1) }
        : { work: next, past: old.past.slice(0, -1), future: [...old.future, ...here] };
    });
  }, []);
  /** Back to the first page. Undo brings the graph back. */
  const clear = useCallback(() => {
    task.current?.abort();
    setBusy(undefined);
    setMessage(undefined);
    setSelected({ trail: [] });
    setLine(old => old.work ? { past: [...old.past.slice(-DEPTH), old.work], future: [] } : old);
  }, []);

  // The details follow when a path that they tell is undone, or another one comes back.
  useEffect(() => {
    if (work) setSelected(old => old.selection?.kind !== "path" || old.selection.path === work.path ? old
      : { selection: work.path ? { kind: "path", path: work.path } : { kind: "item", item: work.seed }, trail: [] });
  }, [work]);

  /**
   * One thing at a time. Starting another, or cancelling, ends the one before it. `what` is
   * asked for in words. An answer that never came is always said, never taken for "nothing".
   */
  const run = useCallback(async (doing: string, what: string, work: (ask: Ask, signal: AbortSignal) => Promise<Message | string | void>) => {
    task.current?.abort();
    const current = task.current = new AbortController();
    setBusy(doing);
    setMessage(undefined);
    const ask: Ask = async (op, input) => {
      const reply = await askServer(op, input, snapshot, current.signal);
      if (!reply.data && reply.reason !== "not-found") throw new Unanswered(reply);
      return reply;
    };
    try {
      const said = await work(ask, current.signal);
      if (said && !current.signal.aborted) setMessage(typeof said === "string" ? { text: said } : said);
    } catch (error) {
      if (current.signal.aborted) return;
      const reply = error instanceof Unanswered ? error.reply : undefined;
      // The banner about newer data says it all.
      if (reply?.reason === "expired") return noticeOutdated();
      const lasting = reply?.reason === "budget" || reply?.reason === "invalid";
      setMessage({
        text: reply ? explain(reply, what) : "That didn't work. Check your connection.",
        ...(lasting ? {} : { action: { label: "Try again", act: () => void run(doing, what, work) } }),
      });
    } finally {
      if (task.current === current) setBusy(undefined);
    }
  }, [snapshot, noticeOutdated]);
  const dismiss = useCallback(() => setMessage(undefined), []);
  const cancel = useCallback(() => { task.current?.abort(); setBusy(undefined); }, []);

  const openView = useCallback((view: View) => run("Opening the view", "the view", async (ask, signal) => {
    const result = await change.replay(view, ask);
    if (signal.aborted) return;
    if (!result) return "The record this graph starts from isn't available.";
    setShown(view.map ? "map" : view.table ? "table" : "graph");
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
    if (item.category === "entity" && work && !contents(work).items.some(({ id }) => id === item.id)) {
      setMessage({ text: `A new graph starts from ${item.label}.`, action: { label: "Back to the last one", act: () => travel(false) }, passing: true });
    }
  }, [show, work, travel]);

  const actions = useMemo(() => {
    const edit = (apply: (work: Workspace) => Workspace) => { if (work) commit(apply(work)); };
    const findPath = (input: Inputs["path"]) => run("Looking for a path", "paths", async (ask, signal) => {
      if (!work) return;
      const reply = await ask("path", input);
      if (signal.aborted) return;
      const path = change.firstPath(input, reply);
      if (!path) {
        const text = `No path of ${plural(input.hops, "link")} or fewer connects these two records in the data you can see.`;
        return input.hops === LIMITS.hops ? text
          : { text, action: { label: `Look up to ${LIMITS.hops} links away`, act: () => void findPath({ ...input, hops: LIMITS.hops }) } };
      }
      commit(change.showPath(work, path));
      show({ kind: "path", path });
      const others = path.choices.length - 1;
      return `Found a path of ${plural(path.facts.length, "link")}.${others ? ` ${others}${path.more ? " or more" : ""} ${others === 1 ? "other is" : "others are"} just as short. Details shows them one by one.` : ""}`;
    });
    return {
      expand: (plan: Plan, most: number = LIMITS.page) => run("Loading links", "links", async (ask, signal) => {
        if (!work) return;
        const limit = Math.min(most, roomFor(work, plan));
        if (!limit) return `This graph is full. It holds up to ${number(LIMITS.graph)} records. Take something off or filter the links first.`;
        const reply = await ask("expand", { ...plan, cursor: opened(work, plan)?.next, limit });
        if (signal.aborted) return;
        if (!reply.data) return explain(reply, "links");
        const next = change.expand(work, plan, reply);
        commit(next);
        const added = contents(next).items.length - contents(work).items.length;
        const left = (reply.total ?? 0) - (opened(next, plan)?.shown ?? 0);
        return { text: `${added ? `Added ${plural(added, "record")}.` : "Everything here was already on the graph."}${left > 0 ? ` ${plural(left, "more", "more")} to show.` : ""}`, seen: added > 0 };
      }),
      collapse: (plan: Plan) => edit(old => change.collapse(old, plan)),
      hide: (id: string) => { edit(old => change.hide(old, id)); if (work) show({ kind: "item", item: work.seed }); },
      move: (id: string, position: Position, same = false) => { if (work) commit(change.move(work, id, position), same); },
      relayout: (layout: Layout) => edit(old => change.relayout(old, layout)),
      startFrom: (item: Item) => {
        commit(change.start(item, work?.layout));
        setShown(old => old === "map" ? "graph" : old);
        show({ kind: "item", item });
      },
      showEvidence: (conclusion: Fact, proof: Proof, premise: Fact) => {
        edit(old => change.showEvidence(old, conclusion.id, proof.premises));
        setShown("graph");
        follow(isItem(premise.object) ? { kind: "fact", fact: premise } : { kind: "item", item: premise.subject });
      },
      findPath,
      pickPath: (path: Path) => { edit(old => change.showPath(old, path)); show({ kind: "path", path }); },
    };
  }, [work, commit, run, show, follow]);

  /** Moves to the newest data and repeats the same steps on it. */
  const [resuming, setResuming] = useState<View>();
  const update = useCallback(() => {
    if (work) setResuming(toView(work, shown));
    updateData();
  }, [work, shown, updateData]);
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
    work, selection, canGoBack: trail.length > 0, shown, filters, busy, message, canUndo: past.length > 0, canRedo: future.length > 0,
    show, follow, back, close, clear, setShown, setFilters, openItem, openView, cancel, update, dismiss,
    undo: () => travel(false), redo: () => travel(true), ...actions,
  };
}
export type Explorer = ReturnType<typeof useExplorerState>;
export const ExplorerContext = createContext<Explorer | undefined>(undefined);
export const useExplorer = () => useContext(ExplorerContext)!;
