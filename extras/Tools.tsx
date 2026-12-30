import { useState, useRef, useEffect } from "react";
import type { Account } from "./client";
import type { Fact, Item } from "../contract";
import type { View } from "../views";
import { post, rpc } from "./api";
import { Questions } from "./Questions";

interface Props {
  session: Account; view: View; facts?: Fact[];
  restore: (view: View) => void; openItem: (id: string) => void;
}
type ChangeSet = { before: string; after: string; changes: { change: string; fact: Fact }[]; truncated: boolean };

function download(name: string, value: unknown) {
  const blob = new Blob([JSON.stringify(value, null, 2)], { type:"application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

function Changes({ id }: { id: string }) {
  const [data, set] = useState<ChangeSet>();
  const [status, say] = useState("Comparing releases…");
  useEffect(() => {
    let active = true;
    post<ChangeSet>("/changes", { id }).then(next => {
      if (active && next.changes) set(next); else if (active) say("Comparison unavailable.");
    }).catch(() => { if (active) say("Comparison unavailable for this item."); });
    return () => { active = false; };
  },[id]);
  if (!data) return <p role="status">{status}</p>;
  return <>
    <p className="meta">Earlier · {data.before}</p><p className="meta">Current · {data.after}</p>
    {!data.changes.length && <p>No changes for this item in the comparable graphs.</p>}
    {data.truncated && <p role="status">Only the first 100 changes are shown.</p>}
    <ul>{data.changes.map(({change, fact:f}) => <li key={f.id}>
      <strong>{change} · {f.kind}</strong><br/>
      {f.subject.label} → {f.predicate.label} → {typeof f.object === "string" ? f.object : f.object.label}
      <div className="meta">Graph {f.graph}</div>
    </li>)}</ul>
  </>;
}

function Proposal({ canExport }: { canExport: boolean }) {
  const [terms, set] = useState<Item[]>([]);
  const [before, select] = useState("");
  const [after, propose] = useState("");
  const [snapshot, pin] = useState("");
  const [status, say] = useState("Loading definitions…");
  useEffect(() => {
    rpc("search", { text:"", category:"relationship", limit:500 }).then(r => {
      if (!r.data) return say("Definitions unavailable.");
      pin(r.snapshot); set(r.data.items);
      say(r.truncated ? "Only the first 500 relationships are available." : "");
    }).catch(() => say("Definitions unavailable."));
  }, []);
  const draft = { v:1, intent:"propose-predicate-remap", snapshot, from:before, to:after };
  return <>
    <p>Prepare a mapping change for review. The published graph stays unchanged.</p>
    {status && <p role="status">{status}</p>}
    <div className="row">{["Current relationship", "Proposed relationship"].map((caption,i) =>
      <label key={caption}>{caption}
        <select value={i ? after : before} onChange={e => (i ? propose : select)(e.target.value)}>
          <option value="">Choose…</option>
          {terms.map(t => <option key={t.id} value={t.id}>{t.label}</option>)}
        </select>
      </label>)}</div>
    {before && after && before !== after && <>
      <pre>{JSON.stringify(draft,null,2)}</pre>
      {canExport && <button onClick={async () => {
        if (await allowed("propose")) download("proposal.json", draft);
      }}>Download for review</button>}
    </>}
  </>;
}

async function allowed(also?: string) {
  try {
    const { capabilities: caps } = await post<Account>("/session",{});
    return caps.includes("export") && (!also || caps.includes(also));
  } catch { return false; }
}

export function Tools({ session, view, restore, openItem, facts }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const can = (name:string) => session.capabilities.includes(name);
  const [panel, choose] = useState("Questions");
  const [mount, show] = useState(false);
  const [ids, list] = useState<string[]>([]);
  const [url, link] = useState("");
  const [message, say] = useState("");
  const tabs = ["Questions", "Views", ...(can("history") ? ["Changes"] : []),
    ...(can("propose") ? ["Proposals"] : [])];
  function open(panel: string) {
    show(true); choose(panel); say(""); link("");
    ref.current?.showModal();
    if (panel === "Views" && can("save")) {
      post<{ ids: string[] }>("/views/list",{}).then(r => list(r.ids ?? [])).catch(() => say("Views unavailable."));
    }
  }
  async function replay(id:string) {
    try {
      const current = await post<View>("/views/open", { id });
      if (!current.seed) throw Error();
      restore(current);
      ref.current?.close();
    } catch { open("Views"); say("View not found."); }
  }
  useEffect(() => {
    function follow() {
      const id = /^#v=([a-zA-Z0-9_-]{43})$/.exec(location.hash)?.[1];
      if (id) { history.replaceState(null, "", "/"); void replay(id); }
    }
    follow();
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, [restore]);
  async function save(shared:boolean) {
    try {
      const data = await post<{id:string}>("/views/save", { view, shared });
      if (!data.id) throw Error();
      list([data.id,...ids].slice(0,50));
      link(shared ? location.origin + "/#v=" + data.id : "");
      say(shared ? "Only signed-in readers can open this link. Their access still applies." : "Private view saved.");
    } catch { say("Unable to save this view."); }
  }
  return <>
    <button className="aux-trigger pc-control" type="button" onClick={() => open("Questions")} aria-haspopup="dialog">Tools</button>
    <dialog className="aux" ref={ref} aria-label="Explorer tools" onClose={() => show(false)}>
      <header><h2>Explorer tools</h2><button onClick={() => ref.current?.close()}>Close</button></header>
      <nav aria-label="Tools">{tabs.map(name => <button key={name} aria-pressed={name===panel}
        onClick={() => open(name)}>{name}</button>)}</nav>
      {mount && panel === "Questions" && <Questions openItem={id => { ref.current?.close(); openItem(id); }} />}
      {mount && panel === "Changes" && (view.seed ? <Changes id={view.seed}/> : <p>Open a record first.</p>)}
      {mount && panel === "Proposals" && <Proposal canExport={can("export")}/>}
      {panel === "Views" && <>
        <p>Views replay the steps you took using the current release and your current access.</p>
        <div className="row">
          {can("save") && <button disabled={!view.seed} onClick={() => save(false)}>Save privately</button>}
          {can("save") && can("share") && <button disabled={!view.seed} onClick={() => save(true)}>Create share link</button>}
          {can("export") && <button disabled={!facts?.length} onClick={async () => {
            const catalog = await rpc("catalog", {});
            if (catalog.data && await allowed()) download("connections.json", {
              v:1, scope:"loaded connections only", graphs:catalog.graphs, facts,
            }); else say("Export unavailable.");
          }}>Export loaded connections</button>}
        </div>
        {url && <label>Share link<input readOnly value={url} onFocus={e => e.currentTarget.select()}/></label>}
        <p role="status">{message}</p>
        {ids.length > 0 && <><h3>Recent views</h3><div className="row">{ids.map(id =>
          <button key={id} onClick={() => replay(id)}>View · {id.slice(0,8)}</button>)}</div></>}
      </>}
    </dialog>
  </>;
}
