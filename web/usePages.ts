import { useEffect, useRef, useState } from "react";
import type { Inputs, Op, Reply } from "../contract";
import { rpc } from "../extras/client";

export type Pages<K extends Op> = {
  pages: Reply<K>[];
  last?: Reply<K>;
  loading: boolean;
  failed: boolean;
  next: () => void;
  retry: () => void;
};

// Make every fetch cancellable. Never show an old result under a new search term.
export function usePages<K extends Op>(
  op: K, input: Inputs[K] | undefined, snapshot?: string, delay = 0,
): Pages<K> {
  const key = JSON.stringify([op, input, snapshot]);
  const [results, setResults] = useState<{ key: string; pages: Reply<K>[]; busy: boolean; failed: boolean }>();
  const load = useRef<(cursor?: string) => void>(() => {});
  useEffect(() => {
    if (!input) return;
    let controller: AbortController | undefined;
    function fetchPage(cursor?: string) {
      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;
      setResults(old => ({ key, pages: cursor && old?.key === key ? old.pages : [], busy: true, failed: false }));
      const params = cursor ? { ...input, cursor } as Inputs[K] : input!;
      rpc(op, params, snapshot, signal).then(page => {
        if (signal.aborted) return;
        setResults(old => ({ key, pages: [...(old?.key === key ? old.pages : []), page], busy: false, failed: false }));
      }).catch(() => {
        if (!signal.aborted) setResults({ key, pages: [], busy: false, failed: true });
      });
    }
    load.current = fetchPage;
    const timeout = setTimeout(fetchPage, delay);
    return () => { clearTimeout(timeout); controller?.abort(); };
  }, [key, delay]);
  const found = results?.key === key ? results : undefined;
  const pages = found?.pages ?? [];
  const last = pages.at(-1);
  return {
    pages, last, loading: !!input && (!found || found.busy), failed: !!found?.failed,
    next: () => { if (last?.next) load.current(last.next); },
    retry: () => load.current(),
  };
}
