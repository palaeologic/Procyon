import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { Count, Graph, Item, Op, Outputs } from "../contract/explorer";
import type { Capability, Session } from "../contract/session";
import { ask } from "./api";
import { looks, type LookOf } from "./parts";
import { usePages, type Pages } from "./pages";

/** A source of records, with the classes that it has records of, the largest first. */
export interface Origin { name: string; classes: Count[] }

/** What this reader may see, and which version of it is on screen. */
export interface Data {
  session: Session;
  can: (capability: Capability) => boolean;
  /** Names the exact data version. Every question on one screen is asked of the same one. */
  snapshot?: string;
  graphs: Graph[];
  entries: Outputs["catalog"]["entries"];
  /** Classes with visible records, and how many. */
  types: Count[];
  /** Where the records come from. */
  origins: Origin[];
  /** What tells a class from another one of the same name: where its records come from. */
  apart: (type: Item) => string | undefined;
  lookOf: LookOf;
  catalog: Pages<"catalog">;
  /** A newer version exists. The old one stays on screen until the reader updates. */
  outdated: boolean;
  noticeOutdated: () => void;
  update: () => void;
}
const Context = createContext<Data | undefined>(undefined);
export const useData = () => useContext(Context)!;

export function DataProvider({ session, children }: { session: Session; children: ReactNode }) {
  const [round, setRound] = useState(0);
  const [outdated, setOutdated] = useState(false);
  const catalog = usePages("catalog", { limit: 500 - round % 2 });
  const { last, retry } = catalog;
  const snapshot = last?.data && last.snapshot;

  useEffect(() => {
    if (!snapshot) return;
    const timer = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      ask("catalog", { limit: 1 }).then(reply => { if (reply.data && reply.snapshot !== snapshot) setOutdated(true); }, () => { /* Asked again soon. */ });
    }, 60_000);
    return () => clearInterval(timer);
  }, [snapshot]);

  const update = useCallback(() => {
    setOutdated(false);
    setRound(old => old + 1);
    retry();
  }, [retry]);
  const value = useMemo((): Data => {
    const types = last?.data?.types ?? [], entries = catalog.all.flatMap(page => page.data?.entries ?? []), origins = originsOf(entries, types);
    return {
      session, can: capability => session.capabilities.includes(capability), snapshot, graphs: last?.graphs ?? [],
      entries, types, origins, apart: type => apart(type, types, origins), lookOf: looks(types), catalog, outdated,
      noticeOutdated: () => setOutdated(true), update,
    };
  }, [session, snapshot, last, catalog, outdated, update]);
  return <Context value={value}>{children}</Context>;
}

/** The classes of each source. A class that only one source has comes with everything that was found out about its records, too. */
export function originsOf(entries: Outputs["catalog"]["entries"], types: Count[]): Origin[] {
  const names = new Map<string, Map<string, Count>>();
  for (const { graph, contents } of entries) {
    if (graph.role !== "records") continue;
    const classes = names.get(graph.origin) ?? names.set(graph.origin, new Map()).get(graph.origin)!;
    for (const { item, count } of contents) classes.set(item.id, { item, count: count + (classes.get(item.id)?.count ?? 0) });
  }
  const all = [...names.values()];
  return [...names].map(([name, classes]) => ({
    name, classes: [...classes.values()].map(own => all.filter(other => other.has(own.item.id)).length > 1 ? own : types.find(({ item }) => item.id === own.item.id) ?? own)
      .sort((a, b) => b.count - a.count),
  }));
}
function apart({ id, label }: Item, types: Count[], origins: Origin[]): string | undefined {
  if (origins.length < 2 || !types.some(({ item }) => item.label === label && item.id !== id)) return undefined;
  return origins.filter(({ classes }) => classes.some(({ item }) => item.id === id)).map(({ name }) => name).join(" and ") || undefined;
}

/** Like usePages, on the data version that is on screen. */
export function useAnswer<K extends Op>(op: K, input: Parameters<typeof usePages<K>>[1], delay?: number): Pages<K> {
  const { snapshot, noticeOutdated } = useData();
  const pages = usePages(op, snapshot ? input : undefined, snapshot, delay);
  const expired = pages.last?.reason === "expired";
  useEffect(() => { if (expired) noticeOutdated(); }, [expired, noticeOutdated]);
  return pages;
}
