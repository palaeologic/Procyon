import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { Session, SignedOut } from "../contract/session";
import { ACCESS_CHANGED, Failed, post } from "./api";
import { Button, Logo } from "./parts";
import { keepViewForSignIn } from "./saved";

const CHECK_EVERY = 60_000;
/** Longest that data stays on screen while access can't be confirmed. Well inside five minutes. */
const TRUST_FOR = 180_000;

type State =
  | { at: "checking" } | { at: "unreachable" } | { at: "stopped" }
  | { at: "out"; how: SignedOut; problem?: string }
  | { at: "in"; session: Session };

/** Shows the app only while the server confirms who this is. When access ends, so does everything on screen. */
export function Gate({ children }: { children: (session: Session, signOut: () => void) => ReactNode }) {
  const [state, setState] = useState<State>({ at: "checking" });
  const confirmed = useRef(0);
  const problem = useRef<string | undefined>(undefined);
  const checks = useRef(0);

  const check = useCallback(async () => {
    const turn = ++checks.current;
    let next: State | undefined;
    try {
      next = { at: "in", session: await post<Session>("/session") };
    } catch (error) {
      if (error instanceof Failed && error.status === 401) next = { at: "out", how: error.body as SignedOut, problem: problem.current };
      else if (Date.now() - confirmed.current > TRUST_FOR) next = { at: "unreachable" };
    }
    // Two checks can overlap, and an older answer must not undo a newer one.
    if (!next || turn !== checks.current) return;
    if (next.at === "in") confirmed.current = Date.now();
    setState(old => old.at === "in" && next.at === "in" && same(old.session, next.session) ? old : next);
  }, []);

  useEffect(() => {
    const arrive = async () => {
      const [, action, value] = /^#(code|sign-in)=([A-Za-z0-9_-]+)$/.exec(location.hash) ?? [];
      if (action) history.replaceState(null, "", "/");
      if (action === "sign-in") problem.current = "Signing in didn't work. Please try again.";
      if (action === "code") {
        await post("/sign-in", { code: value }).catch(() => {
          problem.current = "That link has already been used. The terminal shows a new one.";
        });
      }
      await check();
    };
    void arrive();
    // Opening another sign-in link in the same tab doesn't load the page again.
    const follow = () => { if (location.hash.startsWith("#code=")) void arrive(); };
    window.addEventListener("hashchange", follow);
    const timer = setInterval(() => void check(), CHECK_EVERY);
    const again = () => void check();
    const wake = () => {
      if (document.visibilityState !== "visible") return;
      // A computer that slept may wake up long after access was removed.
      if (confirmed.current && Date.now() - confirmed.current > TRUST_FOR) setState({ at: "checking" });
      void check();
    };
    window.addEventListener(ACCESS_CHANGED, again);
    document.addEventListener("visibilitychange", wake);
    return () => {
      clearInterval(timer);
      window.removeEventListener("hashchange", follow);
      window.removeEventListener(ACCESS_CHANGED, again);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [check]);

  const signOut = useCallback(() => {
    setState({ at: "stopped" });
    void post("/sign-out").finally(() => { problem.current = undefined; return check(); });
  }, [check]);

  if (state.at === "in") return children(state.session, signOut);
  if (state.at === "out") return <SignIn {...state} retry={() => void check()}/>;
  return <Welcome>
    {state.at === "unreachable"
      ? <><h1>Can't reach Procyon</h1><p>Your access couldn't be confirmed, so nothing is shown.</p>
        <Button kind="main" label="Try again" onClick={() => void check()}/></>
      : <p role="status">{state.at === "stopped" ? "Signing out…" : "Checking your access…"}</p>}
  </Welcome>;
}

const same = (a: Session, b: Session) => a.revision === b.revision && a.until === b.until;

function Welcome({ children }: { children: ReactNode }) {
  return <main className="welcome"><section><Logo size={44}/>{children}</section></main>;
}

function SignIn({ how, problem, retry }: { how: SignedOut; problem?: string; retry: () => void }) {
  const [mine, setFailed] = useState<string>();
  const failed = mine ?? problem;
  const code = useRef<HTMLInputElement>(null);
  if (how.mode === "oidc") {
    return <Welcome>
      <h1>{how.title}</h1><p>Sign in to search and explore the data you have access to.</p>
      {failed && <p role="alert" className="problem">{failed}</p>}
      <a className="button main" href="/sign-in" onClick={keepViewForSignIn}>Sign in</a>
    </Welcome>;
  }
  return <Welcome>
    <h1>{how.title}{how.mode === "demo" && " demo"}</h1>
    <p>{how.mode === "demo" && "The records here are made up. "}Open a sign-in link from the terminal that runs Procyon, or paste its code.</p>
    <form onSubmit={event => {
      event.preventDefault();
      const value = code.current!.value.trim().replace(/^.*#code=/, "");
      post("/sign-in", { code: value }).then(retry, () => setFailed("That code doesn't work. Each one can be used once, and the terminal shows the next."));
    }}>
      <label>Sign-in link or code<input ref={code} type="password" autoComplete="one-time-code" required/></label>
      <button type="submit" className="button main">Sign in</button>
    </form>
    {failed && <p role="alert" className="problem">{failed}</p>}
  </Welcome>;
}
