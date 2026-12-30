import { useCallback, useEffect, useRef, useState } from "react";
import type { Inputs, Op, Reply } from "../contract/explorer";
import { ask } from "./api";

export interface Pages<K extends Op> {
  all: Reply<K>[];
  last?: Reply<K>;
  loading: boolean;
  failed: boolean;
  more: () => void;
  retry: () => void;
}
interface State<K extends Op> { key: string; all: Reply<K>[]; busy: boolean; failed: boolean }

/**
 * Loads an answer page by page. A new question cancels the old one, and an old answer is
 * never shown under a new question. No question, no request.
 */
export function usePages<K extends Op>(op: K, input: Inputs[K] | undefined, snapshot?: string, delay = 0): Pages<K> {
  const key = JSON.stringify([op, input ?? null, snapshot]);
  const [state, setState] = useState<State<K>>();
  const load = useRef<(cursor?: string) => void>(() => {});
  useEffect(() => {
    const [, question] = JSON.parse(key) as [K, Inputs[K] | null];
    if (!question) return;
    let leave = new AbortController();
    load.current = cursor => {
      leave.abort();
      const current = leave = new AbortController();
      setState(old => ({ key, all: cursor && old?.key === key ? old.all : [], busy: true, failed: false }));
      ask(op, cursor ? { ...question, cursor } as Inputs[K] : question, snapshot, current.signal).then(reply => {
        if (current.signal.aborted) return;
        setState(old => ({ key, all: [...cursor && old?.key === key ? old.all : [], reply], busy: false, failed: false }));
      }, () => {
        if (!current.signal.aborted) setState(old => ({ key, all: old?.key === key ? old.all : [], busy: false, failed: true }));
      });
    };
    const timer = setTimeout(() => load.current(), delay);
    return () => { clearTimeout(timer); leave.abort(); };
  }, [key, op, snapshot, delay]);
  const found = state?.key === key ? state : undefined;
  const all = found?.all ?? [];
  const last = all.at(-1);
  const next = last?.next;
  return {
    all, last, loading: !!input && (!found || found.busy), failed: !!found?.failed,
    more: useCallback(() => { if (next) load.current(next); }, [next]),
    retry: useCallback(() => load.current(), []),
  };
}
