import { useCallback, useEffect, useState } from "react";
import type { SavedView, View } from "../contract/session";
import { Failed, post } from "./api";
import { useData } from "./data";
import { Button, Copy, Dialog, Icon } from "./parts";
import { moment, plural } from "./words";

/** The identifier is the part after #, which browsers never send to a server or to another site. */
export const linkTo = (id: string) => `${location.origin}/#view=${id}`;
const viewInAddress = () => /^#view=([A-Za-z0-9_-]{43})$/.exec(location.hash)?.[1];
const WAITING = "procyon-view";
/** Signing in leads through another site and back, which loses that part. This tab keeps it meanwhile. */
export function keepViewForSignIn() {
  const id = viewInAddress();
  if (id) sessionStorage.setItem(WAITING, id);
}
/** The shared view this reader came for, once. */
export function takeView(): string | undefined {
  const id = viewInAddress() ?? sessionStorage.getItem(WAITING) ?? undefined;
  sessionStorage.removeItem(WAITING);
  if (viewInAddress()) history.replaceState(null, "", "/");
  return id;
}
export const fetchView = (id: string) => post<View>("/views/open", { id });

export function Saved({ open }: { open: (view: View) => void }) {
  const { can } = useData();
  const [views, setViews] = useState<SavedView[]>();
  const [problem, setProblem] = useState<string>();
  const load = useCallback(() => {
    post<SavedView[]>("/views/list").then(setViews, () => setProblem("Couldn't load your saved views. Try again in a moment."));
  }, []);
  useEffect(load, [load]);
  const start = (id: string) => fetchView(id).then(open, error =>
    setProblem(error instanceof Failed && error.status === 404 ? "That view isn't available." : "Couldn't open that view. Try again."));
  return <main className="page" id="main">
    <h1>Saved views</h1>
    <p className="lead">A view repeats your steps on the current data. It stores no results, and whoever opens a shared one only sees what they have access to.</p>
    {problem && <p role="alert" className="problem">{problem}</p>}
    {!views && !problem && <p className="loading" role="status">Loading your views…</p>}
    {views?.length === 0 && <div className="empty"><Icon name="saved" size={30}/><p>You haven't saved a view yet. Explore some records, then choose Save view above the graph.</p></div>}
    {!!views?.length && <table><thead><tr><th scope="col">Starts from</th><th scope="col">Steps</th><th scope="col">Saved</th><th scope="col">Who can open it</th><th scope="col"><span className="unseen">Actions</span></th></tr></thead>
      <tbody>{views.map(({ id, label, steps, shared, savedAt }) => <tr key={id}>
        <td><button type="button" className="cell" onClick={() => void start(id)}>{label}</button></td><td>{plural(steps, "step")}</td><td>{moment(savedAt)}</td>
        <td>{shared ? "Anyone signed in who has the link" : "Only you"}</td>
        <td><div className="row">{shared && can("share") && <Copy text={linkTo(id)} label="Copy link"/>}
          <Button icon="bin" label={`Delete the view of ${label}`} hideLabel kind="quiet" onClick={() => void post("/views/remove", { id }).then(load, () => setProblem("Couldn't delete that view. Try again."))}/></div></td></tr>)}</tbody></table>}
  </main>;
}

export function SaveView({ view, close }: { view: View; close: () => void }) {
  const { can } = useData();
  const [saved, setSaved] = useState<{ id: string; shared: boolean }>();
  const [failed, setFailed] = useState(false);
  const store = (shared: boolean) => post<{ id: string }>("/views/save", { view, shared }).then(({ id }) => setSaved({ id, shared }), () => setFailed(true));
  return <Dialog title="Save this view" onClose={close}>
    {!saved && <><p>Procyon saves the steps you took, not what you found. Opening the view repeats them on the data as it is then.</p>
      <div className="row"><Button kind="main" icon="saved" label="Save for me" onClick={() => void store(false)}/>
        {can("share") && <Button icon="link" label="Save and share a link" onClick={() => void store(true)}/>}</div></>}
    {saved && <p role="status">Saved. You can find it under Saved views.</p>}
    {saved?.shared && <><label>Link<input readOnly value={linkTo(saved.id)} onFocus={event => event.currentTarget.select()}/></label>
      <p className="hint">It only works for people who can sign in, and shows each of them only what they have access to.</p><Copy text={linkTo(saved.id)} label="Copy link"/></>}
    {failed && <p role="alert" className="problem">Couldn't save this view. You may have reached the most you can keep.</p>}
  </Dialog>;
}
