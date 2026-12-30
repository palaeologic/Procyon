import type { Authenticator } from "./auth.ts";
import { keyOf, sha, token, validId, type Access, type Identity, type ReleaseSource } from "./access.ts";
import type { Views } from "./views.ts";
import type { View } from "../views.ts";
import type { Reply, Op, Status } from "../contract.ts";
import { Limited, Pool } from "./pool.ts";

export interface Options {
  origin: string;
  source: ReleaseSource;
  access: Access;
  auth: Authenticator;
  views?: Views;
  prohibited: string[];
  start?: string;
  title?: string;
}

const headers = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "cross-origin-resource-policy": "same-origin",
  "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};
const json = (data: unknown, status = 200) => Response.json(data, { status, headers });
const miss = () => json({ error: "Not found" }, 404);
const failed = (reason: Status["reason"]) => json({ v: 1, graphs: [], snapshot: "", complete: false,
  stale: false, returned: 0, truncated: reason === "timeout" || reason === "bytes", reason });
const assets = new Map([["/", "index.html"], ["/app.js","app.js"], ["/app.css","app.css"]]);
const maxBody = 32 * 1024;

export async function application(opts: Options) {
  const { auth, access, source, views, origin } = opts;
  const local = auth.mode === "local";
  if (local && !/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(origin)) throw Error("Local demo only");
  const prefix = local ? "pc-" : "__Host-pc-";
  const set = (key:string, value:string, seconds:number) =>
    prefix + key + "=" + value + "; Path=/; HttpOnly; SameSite=Lax; Max-Age=" + seconds + (local ? "" : "; Secure");
  const sessions = new Map<string, Identity & { until: number }>();
  const inflight = new Map<string, number>();
  const bundles = await source.read();
  const exact = bundles.current.graphs.map(g => g.id).sort().join(",");
  const pool = new Pool(bundles, opts.prohibited);
  function session(identity?: Identity & { until: number }) {
    if (!identity || identity.until <= Date.now()) return json({ error: "Sign-in failed" }, 401);
    for (const [k,v] of sessions) if (v.until <= Date.now()) sessions.delete(k);
    if (sessions.size >= 4096) return json({}, 503);
    const id = token();
    const until = Math.min(identity.until, Date.now() + 3_600_000);
    sessions.set(id, { ...identity, until });
    return new Response(null, { status: 303, headers: { ...headers, location: "/",
      "set-cookie": set("session", id, Math.floor((until - Date.now()) / 1000)) } });
  }
  async function handle(request: Request) {
    const url = new URL(request.url);
    const route = url.pathname;
    const host = new URL(origin).host;
    if (request.headers.get("host") !== host ||
        (local && [...request.headers.keys()].some(k => k === "forwarded" || k.startsWith("x-forwarded-")))) return miss();
    if (url.search && route !== "/callback") return miss();
    const cookies = new Bun.CookieMap(request.headers.get("cookie") ?? "");
    const sessionId = cookies.get(prefix + "session") ?? "";
    if (request.method === "GET") {
      const file = assets.get(route);
      if (file) return new Response(Bun.file("dist/" + file), { headers });
      if (route === "/health") return json({ ok: true });
      if (route === "/authorize" && auth.begin) {
        const { flow, location } = auth.begin();
        return new Response(null, { status: 303, headers: { ...headers,
          location, "set-cookie": set("flow", flow, 180) } });
      }
      if (route === "/callback" && !local) {
        const flow = cookies.get(prefix + "flow") ?? "";
        return session(await auth.finish(new URL("/callback" + url.search, origin), flow, undefined));
      }
      return miss();
    }
    if (request.method !== "POST" || request.headers.get("origin") !== origin ||
        request.headers.get("content-type") !== "application/json") return miss();
    let body;
    try {
      const bytes = await request.arrayBuffer();
      if (bytes.byteLength > maxBody) return json({}, 413);
      body = JSON.parse(new TextDecoder().decode(bytes));
      if (!body || typeof body !== "object" || Array.isArray(body)) return failed("invalid");
    } catch { return failed("invalid"); }
    if (route === "/login" && local) return session(await auth.finish(url, "", body.code));
    if (route === "/logout") {
      sessions.delete(sessionId);
      return new Response(null, { status: 204, headers: { ...headers, "set-cookie": set("session","",0) } });
    }
    const who = sessions.get(sessionId);
    if (!who || who.until <= Date.now()) return json({ mode: auth.mode, title: opts.title }, 401);
    const owner = keyOf(who);
    const count = inflight.get(owner) ?? 0;
    if (count >= 2) return failed("busy");
    inflight.set(owner, count + 1);
    try {
      const permission = await access.decide(who);
      // A host instance is dedicated to exactly one access set. Never widen a
      // smaller grant or route an unexpected decision to a shared dataset.
      if (!local && permission.graphs.join(",") !== exact) return json({ mode: "oidc" }, 401);
      const stamp = JSON.stringify(permission);
      const can = (name:string) => permission.capabilities.includes(name);
      const signal = request.signal;
      let output: unknown;
      if (route === "/session") {
        output = { name: local ? who.subject : "Reader", capabilities: permission.capabilities,
          start: can("read") ? opts.start : undefined, title: opts.title, until: who.until,
          revision: sha(sessionId + stamp) };
      } else if (route === "/rpc") {
        const answer = await pool.run<Reply<Op>>(permission, { kind: "rpc", body }, signal);
        const late = await source.late();
        answer.stale ||= answer.graphs.some(g => late.includes(g.id));
        output = answer;
      } else if (route === "/changes" && can("history") && validId(body.id)) {
        output = await pool.run(permission, { kind: "changes", id: body.id }, signal);
      } else if (route === "/views/save" && views && can("save") && typeof body.shared === "boolean"
          && (!body.shared || can("share"))) {
        const view = await pool.run<View>(permission, { kind:"view", view: body.view, saving:true }, signal);
        if (!view) return miss();
        output = { id: await views.save(owner, view, body.shared) };
      } else if (route === "/views/list" && views && can("save")) {
        output = { ids: await views.list(owner) };
      } else if (route === "/views/open" && views && can("read") && validId(body.id)) {
        const view = await views.load(owner, body.id);
        output = await pool.run(permission, { kind: "view", view: view ?? {} as View, saving:false }, signal);
      }
      if (!sessions.has(sessionId) || who.until <= Date.now() ||
          stamp !== JSON.stringify(await access.decide(who))) return json({ mode: auth.mode }, 401);
      if (!output) return miss();
      if (Buffer.byteLength(JSON.stringify(output)) > 2 * 1024 * 1024) return failed("bytes");
      return json(output);
    } finally {
      const left = (inflight.get(owner) ?? 1) - 1;
      if (left) inflight.set(owner, left); else inflight.delete(owner);
    }
  }
  return {
    close: () => pool.close(),
    async fetch(req: Request) {
      try { return await handle(req); }
      catch (e) {
        if (e instanceof Limited) return failed(e.reason);
        return new URL(req.url).pathname === "/rpc" ? failed("unavailable") : json({ error:"Unavailable" }, 503);
      }
    },
  };
}

export function listen(app: Awaited<ReturnType<typeof application>>, port: number, socket?: string) {
  return Bun.serve({
    ...(socket ? { unix: socket } : { port, hostname: "127.0.0.1" }),
    development: false, maxRequestBodySize: maxBody,
    fetch(request, server) {
      if (!socket && server.requestIP(request)?.address !== "127.0.0.1") return miss();
      return app.fetch(request);
    },
    error: () => json({ error:"Unavailable" }, 503),
  });
}
