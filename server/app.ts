import { identifier } from "../contract/check.ts";
import type { Reason, Status } from "../contract/explorer.ts";
import type { Capability, Session, SignedOut, View } from "../contract/session.ts";
import { readable } from "../engine/readable.ts";
import { isView } from "../engine/view.ts";
import { digest } from "../engine/digest.ts";
import { keyOf, NOTHING, type AccessProvider, type Decision } from "./access.ts";
import { body, cookies, empty, json, missing } from "./http.ts";
import { whereabouts, type Report } from "./log.ts";
import { Refused, type Answers, type Plan } from "./pool.ts";
import type { Live, ReleaseSource } from "./releases.ts";
import type { Sessions, SignedIn } from "./sessions.ts";
import type { SignIn } from "./signin.ts";
import type { ViewStore } from "./views.ts";
import type { Job } from "./worker.ts";

export interface Options {
  /** Addresses browsers use to reach this server. Anything sent to another name is ignored. */
  origins: string[];
  signIn: SignIn;
  access: AccessProvider;
  /** What there is to read, and who answers. Live databases take the place of both. */
  releases: Pick<ReleaseSource, "live">;
  pool: Answers;
  sessions: Sessions;
  views?: ViewStore;
  assets: Map<string, Response>;
  report: Report;
  title: string;
  notice?: string;
  start?: string;
  /**
   * `dedicated` serves one exact set of graphs and nobody else, so readers with different
   * access never share a machine. `workers` serves every set, each from its own worker.
   */
  isolation: "dedicated" | "workers";
}

export const MOST_BYTES = 64 * 1024;
/** Answers one person may wait for at the same time. */
const AT_ONCE = 4;

/** A view that starts from a record nobody has: this is no valid identifier. */
const NOWHERE: View = { v: 1, seed: "?", steps: [], layout: "radial", table: false };

/** An empty reply that says why, and nothing about what was asked for. */
const failed = (reason: Reason) => json({
  v: 1, snapshot: "", graphs: [], stale: false, complete: false, truncated: reason === "timeout", returned: 0, reason,
} satisfies Status);

export function application(options: Options) {
  const { signIn, access, releases, pool, sessions, views, report, title } = options;
  const secure = options.origins.every(origin => origin.startsWith("https:"));
  const hosts = new Map(options.origins.map(origin => [new URL(origin).host, origin]));
  const cookie = cookies(options.origins[0]);
  const strict: HeadersInit = secure ? { "strict-transport-security": "max-age=31536000" } : {};
  const waiting = new Map<string, number>();
  const signedOut = () => json({ mode: signIn.mode, title } satisfies SignedOut, 401);

  /** What this person may do now, on what is live now. Nobody's grant is ever widened to fit. */
  async function permission(who: SignedIn): Promise<{ decision: Decision; plan: Plan }> {
    const [decision, live] = await Promise.all([access.decide(who), releases.live()]);
    const graphs = readable(live, decision.graphs, live.quarantined);
    const allowed = options.isolation === "workers" || same(graphs.map(graph => graph.id), everything(live));
    if (!graphs.length || !allowed) return { decision: NOTHING, plan: { graphs: [], late: [] } };
    return { decision, plan: { graphs, late: live.late } };
  }

  function open(who: { issuer: string; subject: string } | undefined, answer: (headers: HeadersInit) => Response, refused: () => Response) {
    const session = who && sessions.start(who);
    if (!session) return refused();
    return answer({ "set-cookie": cookie.set("session", session.token, session.seconds) });
  }

  async function page(request: Request, url: URL): Promise<Response> {
    if (signIn.mode === "oidc" && url.pathname === "/sign-in") {
      const { location, note } = await signIn.begin();
      return empty(303, { location, "set-cookie": cookie.set("flow", note, 300) });
    }
    if (signIn.mode === "oidc" && url.pathname === "/callback") {
      const back = new URL(options.origins[0] + "/callback" + url.search);
      const who = await signIn.finish(back, cookie.get(request, "flow") ?? "").catch(() => {
        report("sign-in-refused");
        return undefined;
      });
      const response = open(who, headers => empty(303, { location: "/", ...headers }), () => empty(303, { location: "/#sign-in=failed" }));
      response.headers.append("set-cookie", cookie.set("flow", "", 0));
      return response;
    }
    // Nothing about a reader belongs in an address, so no page takes one.
    return url.search ? missing() : options.assets.get(url.pathname)?.clone() ?? missing();
  }

  async function action(request: Request, path: string): Promise<Response> {
    const input = await read(request);
    if (input === undefined) return path === "/rpc" ? failed("invalid") : json({ error: "Not a valid request" }, 400);
    const id = cookie.get(request, "session");
    if (path === "/sign-in" && signIn.mode !== "oidc") {
      return open(signIn.redeem(input.code), headers => empty(204, headers), signedOut);
    }
    if (path === "/sign-out") {
      sessions.end(id);
      return empty(204, { "set-cookie": cookie.set("session", "", 0) });
    }
    const who = sessions.find(id);
    if (!who) return signedOut();
    const before = await permission(who);
    const answer = await perform(request, path, input, who, before);
    // Access can be removed while an answer is being worked out. If so, nobody gets it.
    const after = await permission(who);
    if (!sessions.find(id) || after.decision.revision !== before.decision.revision ||
        !same(after.plan.graphs.map(graph => graph.id), before.plan.graphs.map(graph => graph.id))) return signedOut();
    return answer;
  }

  async function perform(request: Request, path: string, input: Record<string, unknown>, who: SignedIn,
                         { decision, plan }: { decision: Decision; plan: Plan }): Promise<Response> {
    const can = (capability: Capability) => decision.capabilities.includes(capability);
    if (path === "/session") {
      pool.prepare(plan);
      return json({
        mode: signIn.mode, name: signIn.mode === "oidc" ? "Signed in" : who.subject, title, notice: options.notice, start: options.start,
        capabilities: decision.capabilities.filter(one => views || one !== "save" && one !== "share"),
        revision: digest([keyOf(who), decision.revision, ...plan.graphs.map(graph => graph.id)].join("\n")).slice(0, 32), until: who.until,
      } satisfies Session);
    }
    const owner = keyOf(who);
    const run = (job: Job) => limited(owner, () => pool.run(plan, job, request.signal));
    if (path === "/rpc") {
      if (input.op === "changes" && !can("history")) return failed("not-found");
      try {
        return body(await run({ kind: "ask", request: input }));
      } catch (error) {
        if (error instanceof Refused) return failed(error.reason);
        throw error;
      }
    }
    if (!views) return missing();
    if (path === "/views/list" && can("save")) return body(await run({ kind: "views", views: await views.list(owner) }));
    if (path === "/views/save" && can("save") && isView(input.view) && typeof input.shared === "boolean" && (!input.shared || can("share"))) {
      // Keep only what this person can see now, so a view can't be used to test for anything else.
      const view = JSON.parse(await run({ kind: "view", view: input.view }));
      const saved = view && await views.save(owner, view, input.shared);
      return saved ? json({ id: saved }) : missing();
    }
    if (path === "/views/open" && can("read") && identifier(input.id)) {
      // A view that doesn't exist takes the same way through as one that starts somewhere hidden.
      const view = await views.open(owner, input.id) ?? NOWHERE;
      const seen = await run({ kind: "view", view });
      return seen === "null" ? missing() : body(seen);
    }
    if (path === "/views/remove" && can("save") && identifier(input.id)) {
      await views.remove(owner, input.id);
      return empty(204);
    }
    return missing();
  }

  async function limited<T>(owner: string, work: () => Promise<T>): Promise<T> {
    const count = waiting.get(owner) ?? 0;
    if (count >= AT_ONCE) throw new Refused("busy");
    waiting.set(owner, count + 1);
    try {
      return await work();
    } finally {
      const left = waiting.get(owner)! - 1;
      if (left) waiting.set(owner, left);
      else waiting.delete(owner);
    }
  }

  return async function respond(request: Request): Promise<Response> {
    const url = new URL(request.url);
    try {
      if (url.pathname === "/health") return json({ ok: true });
      if (url.pathname === "/ready") return await releases.live().then(() => json({ ok: true }), () => json({ ok: false }, 503));
      const origin = hosts.get(request.headers.get("host") ?? "");
      if (!origin) return missing();
      const response = request.method === "GET" ? await page(request, url)
        : request.method === "POST" && request.headers.get("origin") === origin && !url.search ? await action(request, url.pathname)
          : missing();
      for (const [name, value] of Object.entries(strict)) response.headers.set(name, value);
      return response;
    } catch (error) {
      if (!(error instanceof Refused)) report("request-failed", whereabouts(error));
      return url.pathname === "/rpc" ? failed("unavailable") : json({ error: "Unavailable" }, 503);
    }
  };
}

const same = (a: string[], b: string[]) => a.length === b.length && a.every((value, i) => value === b[i]);
const everything = (live: Live) => readable(live, live.graphs.map(graph => graph.id), live.quarantined).map(graph => graph.id);

/** The JSON object in a request, or undefined when it is anything else. */
async function read(request: Request): Promise<Record<string, unknown> | undefined> {
  if (request.headers.get("content-type") !== "application/json") return undefined;
  try {
    const data = await request.arrayBuffer();
    if (data.byteLength > MOST_BYTES) return undefined;
    const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data));
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  } catch {
    return undefined;
  }
}

/** Listens on one address. A demo passes a loopback address, so nothing outside this computer can reach it. */
export function listen(respond: (request: Request) => Promise<Response>, hostname: string, port: number) {
  return Bun.serve({
    hostname, port, development: false, maxRequestBodySize: MOST_BYTES, idleTimeout: 30,
    fetch: request => respond(request), error: () => json({ error: "Unavailable" }, 503),
  });
}
