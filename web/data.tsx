import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { Count, Graph, Op, Outputs } from "../contract/explorer";
import type { Capability, Session } from "../contract/session";
import { ask } from "./api";
import { looks, type LookOf } from "./parts";
import { usePages, type Pages } from "./pages";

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
    const types = last?.data?.types ?? [];
    return {
      session, can: capability => session.capabilities.includes(capability), snapshot, graphs: last?.graphs ?? [],
      entries: catalog.all.flatMap(page => page.data?.entries ?? []), types, lookOf: looks(types), catalog, outdated,
      noticeOutdated: () => setOutdated(true), update,
    };
  }, [session, snapshot, last, catalog, outdated, update]);
  return <Context value={value}>{children}</Context>;
}

/** Like usePages, on the data version that is on screen. */
export function useAnswer<K extends Op>(op: K, input: Parameters<typeof usePages<K>>[1], delay?: number): Pages<K> {
  const { snapshot, noticeOutdated } = useData();
  const pages = usePages(op, snapshot ? input : undefined, snapshot, delay);
  const expired = pages.last?.reason === "expired";
  useEffect(() => { if (expired) noticeOutdated(); }, [expired, noticeOutdated]);
  return pages;
}
