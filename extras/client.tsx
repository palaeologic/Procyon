import { useState, useEffect, type ReactNode, type FormEvent } from "react";
import { post } from "./api";
import "./client.css";
export { rpc } from "./api";
export { Tools } from "./Tools";
export type { View } from "../views";

export type Account = { name: string; start?: string; title?: string; capabilities: string[]; logout: () => void };
type Status = Partial<Account> & { mode?: "local" | "oidc"; until?: number; revision?: string };

export function Session({ children }: { children: (session: Account) => ReactNode }) {
  const [status, set] = useState<Status>();
  const [message, notify] = useState("");
  useEffect(() => {
    let alive = true, current = 0;
    async function check() {
      const serial = ++current;
      try {
        const response = await fetch("/session", { method:"POST", headers:{"content-type":"application/json"},
          body:"{}", signal:AbortSignal.timeout(6000) });
        const next: Status = await response.json();
        if (!alive || serial !== current) return;
        if (response.status !== 401 && !next.revision) throw Error();
        set(next);
        if (next.title) document.title = next.title + " Explorer";
      } catch {
        if (alive && serial === current) set({});
      }
    }
    function resume() {
      if (document.visibilityState === "visible") {
        document.documentElement.classList.add("pc-checking");
        void check().finally(() => document.documentElement.classList.remove("pc-checking"));
      }
    }
    function suspend() { document.documentElement.classList.add("pc-checking"); }
    function clear() { set(undefined); void check(); }
    const timer = setInterval(check, 45_000);
    window.addEventListener("signedout", clear);
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("pageshow", resume);
    window.addEventListener("pagehide", suspend);
    void check();
    return () => {
      alive = false; clearInterval(timer);
      window.removeEventListener("signedout", clear);
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("pageshow", resume);
      window.removeEventListener("pagehide", suspend);
    };
  }, []);
  const logout = () => {
    set(undefined);
    void post("/logout", {}).finally(() => location.replace("/"));
  };
  if (status?.revision && status.name && status.capabilities) {
    return <div style={{display:"contents"}} key={status.revision}>{children({
      name: status.name, title: status.title, start: location.hash.startsWith("#v=") ? undefined : status.start,
      capabilities: status.capabilities, logout,
    })}</div>;
  }
  async function login(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const code = new FormData(e.currentTarget).get("code");
    e.currentTarget.reset();
    try {
      const result = await fetch("/login", { method:"POST", redirect:"follow",
        headers:{"content-type":"application/json"}, body: JSON.stringify({ code }) });
      if (!result.ok) throw Error();
      location.reload();
    } catch { notify("Sign-in failed. Check the current one-time code and try again."); }
  }
  return <main className="auth">
    <section>
      <svg width="68" height="62" viewBox="0 0 68 62" fill="none" aria-hidden="true">
        <path d="M12 17 42 8 56 34 22 52 12 17 56 34M42 8 22 52" stroke="currentColor" strokeWidth="1.6"/>
        {[[12,17],[42,8],[56,34],[22,52]].map(([x,y],i) =>
          <circle key={x} cx={x} cy={y} r={i===3?9:7} fill={i===3?"#d18b36":"currentColor"}/>)}
      </svg>
      <p className="wordmark">{status?.title ?? "Procyon"} / Explorer</p>
      <h1>{!status ? "Checking access…" : status.mode ? "Sign in to explore" : "Service unavailable"}</h1>
      {status?.mode === "local" ? <form onSubmit={login}>
        <p>This local demo uses synthetic records. Choose a reader’s code from <code>.local/demo/codes.json</code> on this computer.</p>
        <label>One-time code<input name="code" type="password" autoComplete="one-time-code" maxLength={64} required /></label>
        <button>Open Explorer <span aria-hidden="true">→</span></button>
        <div role="alert">{message}</div>
      </form> : status?.mode === "oidc" ? <a href="/authorize">Continue to sign-in →</a>
        : status && <button onClick={() => location.reload()}>Try again</button>}
    </section>
  </main>;
}
