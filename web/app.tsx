import { useCallback, useEffect, useState } from "react";
import type { Item } from "../contract/explorer";
import type { Session, View } from "../contract/session";
import { Ask, nothingAsked, type Asking } from "./ask";
import { DataProvider, useData } from "./data";
import { Definitions } from "./definitions";
import { AboutData } from "./dialogs";
import { Expert, useQueries } from "./expert";
import { Explore, type Panel } from "./explore";
import { ExplorerContext, useExplorerState } from "./explorer";
import { Button, Icon, Logo, type IconName } from "./parts";
import { fetchView, Saved, takeView } from "./saved";
import type { SearchState } from "./search";
import { lately } from "./words";

type Section = "explore" | "ask" | "query" | "definitions" | "saved";
const SECTIONS: [Section, string, IconName][] = [["explore", "Explore", "explore"], ["ask", "Ask", "ask"], ["query", "Query", "code"], ["definitions", "Definitions", "book"], ["saved", "Saved views", "saved"]];
/** On a narrow screen only one part of Explore fits. */
const PANELS: [Panel, string, IconName][] = [["search", "Search", "search"], ["graph", "Graph", "explore"], ["details", "Details", "info"]];

export function App({ session, signOut }: { session: Session; signOut: () => void }) {
  return <DataProvider session={session}><Shell signOut={signOut}/></DataProvider>;
}

/** Remembers only light or dark, and only in this browser. */
function useTheme(): [boolean, () => void] {
  const [dark, setDark] = useState(() => {
    const kept = localStorage.getItem("procyon-theme");
    return kept ? kept === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
  });
  useEffect(() => { document.documentElement.dataset.theme = dark ? "dark" : "light"; }, [dark]);
  return [dark, () => { localStorage.setItem("procyon-theme", dark ? "light" : "dark"); setDark(!dark); }];
}

function Shell({ signOut }: { signOut: () => void }) {
  const { session, can, outdated, snapshot } = useData();
  const explorer = useExplorerState();
  const queries = useQueries();
  const [section, setSection] = useState<Section>("explore");
  const [panel, setPanel] = useState<Panel>("graph");
  const [search, setSearch] = useState<SearchState>({ text: "" });
  const [asking, setAsking] = useState(nothingAsked);
  /** What to look for in the definitions, when a search among the records found nothing. */
  const [finding, setFinding] = useState("");
  const [about, setAbout] = useState(false);
  const [missing, setMissing] = useState(false);
  const [dark, toggleTheme] = useTheme();
  const { openItem, openView, work, update } = explorer;
  // With nothing on the graph there is nothing to keep, so move to the new version without asking.
  useEffect(() => { if (outdated && !work) update(); }, [outdated, work, update]);

  const go = useCallback((place: Section, text = "") => { setFinding(text); setSection(place); }, []);
  const openRecord = useCallback((item: Item) => { setSection("explore"); openItem(item); }, [openItem]);
  const ask = useCallback((next: Partial<Asking>) => setAsking(old => ({ ...old, ...next })), []);
  const openSaved = useCallback((view: View) => { setSection("explore"); void openView(view); }, [openView]);
  useEffect(() => { document.title = `${SECTIONS.find(([key]) => key === section)![1]} · ${session.title}`; }, [section, session.title]);
  useEffect(() => {
    if (!snapshot) return;
    const follow = () => {
      const id = takeView();
      if (id) fetchView(id).then(openSaved, () => setMissing(true));
    };
    follow();
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, [snapshot, openSaved]);
  const change = useCallback((next: Partial<SearchState>) => setSearch(old => ({ ...old, ...next })), []);
  const browse = (type: string) => { setSection("explore"); setPanel("search"); change({ text: "", type, origin: undefined }); };

  return <ExplorerContext value={explorer}>
    <a className="skip" href="#main">Skip to the main part</a>
    <div className="shell">
      <header className="top">
        <div className="brand"><Logo/><b title={session.title}>{session.title}</b></div>
        <nav aria-label="Sections">{SECTIONS.filter(([key]) => (key !== "saved" || can("save")) && (key !== "query" || can("query"))).map(([key, label, icon]) =>
          <button key={key} type="button" title={label} aria-current={section === key ? "page" : undefined} onClick={() => go(key)}><Icon name={icon}/><span>{label}</span></button>)}</nav>
        <Freshness onClick={() => setAbout(true)}/>
        <Button icon={dark ? "sun" : "moon"} label={dark ? "Use the light theme" : "Use the dark theme"} hideLabel kind="quiet" onClick={toggleTheme}/>
        {session.mode !== "local" && <span className="person">{session.name}</span>}
        <Button icon="leave" label="Sign out" hideLabel kind="quiet" onClick={signOut}/>
      </header>
      <Ending/>
      {outdated && work && <div className="banner" role="status"><span>Your data has been updated since you opened it.</span><Button label="Update" onClick={update}/></div>}
      {missing && <div className="banner" role="alert"><span>That view isn't available. It may have been deleted, or it starts from something you can't see.</span><Button label="Close" onClick={() => setMissing(false)}/></div>}
      {section === "explore" && work && <nav className="panels" aria-label="Panels">{PANELS.filter(([key]) => key !== "details" || explorer.selection).map(([key, label, icon]) =>
        <button key={key} type="button" aria-current={panel === key ? "true" : undefined} onClick={() => setPanel(key)}><Icon name={icon}/>{label}</button>)}</nav>}
      {section === "explore" && <Explore dark={dark} panel={panel} setPanel={setPanel} search={search} setSearch={change} go={go}/>}
      {section === "ask" && <Ask state={asking} change={ask} open={openRecord} dark={dark}/>}
      {section === "query" && <Expert queries={queries} open={openRecord}/>}
      {section === "definitions" && <Definitions dark={dark} browse={browse} find={finding}/>}
      {section === "saved" && <Saved open={openSaved}/>}
      {(session.notice || session.mode === "local") && <footer className="bottom"><span>{session.notice ?? "Only you can see this, and only on this computer. Nothing is kept when you stop Procyon."}</span><a href="/licences.txt" target="_blank" rel="noreferrer">Licences</a></footer>}
    </div>
    {about && <AboutData close={() => setAbout(false)}/>}
  </ExplorerContext>;
}

const WARN = 5 * 60_000;

/** Says in time that the session ends. Signing in again in another tab renews it here too, with everything still on screen. */
function Ending() {
  const { session: { until, mode } } = useData();
  const [soon, setSoon] = useState(false);
  useEffect(() => {
    setSoon(false);
    const timer = setTimeout(() => setSoon(true), Math.max(until - Date.now() - WARN, 0));
    return () => clearTimeout(timer);
  }, [until]);
  if (!soon) return null;
  const time = new Date(until).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  return <div className="banner" role="alert">
    <span>You will be signed out at {time}, and what is on screen goes with it. {mode !== "oidc" && "To go on, open the next sign-in link from the terminal."}</span>
    {mode === "oidc" && <a className="button" href="/sign-in" target="_blank" rel="noreferrer">Stay signed in</a>}
  </div>;
}

/** Always visible: how fresh the data on screen is. */
function Freshness({ onClick }: { onClick: () => void }) {
  const { graphs, catalog, session } = useData();
  if (!graphs.length) return <span className="spacer"/>;
  const late = graphs.filter(graph => graph.stale);
  const sources = graphs.filter(graph => graph.role === "records");
  const newest = [...sources.length ? sources : graphs].sort((a, b) => b.releasedAt.localeCompare(a.releasedAt))[0];
  if (newest.live) {
    const missing = graphs.filter(graph => graph.missing), named = (missing.length ? missing : graphs);
    return <button type="button" className={missing.length ? "freshness stale" : "freshness"} onClick={onClick} title="About this data">
      <Icon name={missing.length ? "warning" : "data"} size={16}/>
      <span><b>{missing.length ? "No answer from" : "Live"}</b>{missing.length ? " " : " · "}{named[0].origin}{named.length > 1 && ` and ${named.length - 1} more`}</span>{catalog.loading && <span className="unseen">Loading</span>}
    </button>;
  }
  return <button type="button" className={late.length ? "freshness stale" : "freshness"} onClick={onClick} title="About this data">
    <Icon name={late.length ? "warning" : "data"} size={16}/>
    <span>{late.length ? <><b>Out of date:</b> {late[0].origin}{late.length > 1 && ` and ${late.length - 1} more`}</>
      : session.mode === "local" ? <><b>Your files</b>, read {lately(newest.sourceAt)}</>
      : <><b>Up to date</b>, {lately(newest.releasedAt)}</>}</span>{catalog.loading && <span className="unseen">Loading</span>}
  </button>;
}
