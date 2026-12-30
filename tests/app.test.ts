import { afterEach, expect, test } from "bun:test";
import { application } from "../server/app.ts";
import { Catalog, decision, denied, MountedRelease, type Access } from "../server/access.ts";
import { codes, demoAccess, demoMode, demoSource } from "../server/demo.ts";
import { DemoViews } from "../server/views.ts";
import { Pool } from "../server/pool.ts";

const origin = "http://127.0.0.1:8061";
const cleanup: (() => void)[] = [];
afterEach(() => { for (const f of cleanup.splice(0)) f(); });

async function setup(access: Access = demoAccess(), late: string[] = []) {
  let current: Record<string,string> = {};
  const auth = await codes(async entries => { current = { ...entries }; });
  const source = demoSource();
  source.late = async () => late;
  const app = await application({ auth, access, source, views:new DemoViews(), origin, prohibited:["blocked"] });
  cleanup.push(app.close);
  const post = (path: string, value: unknown, cookie = "", site = origin) =>
    app.fetch(new Request(origin + path, { method:"POST", body:JSON.stringify(value),
      headers:{ origin:site, host:"127.0.0.1:8061", "content-type":"application/json", cookie } }));
  async function login(person: string) {
    const response = await post("/login", { code:current[person] });
    expect(response.status).toBe(303);
    const cookie = response.headers.get("set-cookie")!.split(";")[0];
    const request = async (path:string, value:unknown) => {
      const result = await post(path, value, cookie);
      return result.status === 204 ? {} : await result.json() as any;
    };
    return { request, cookie, rpc:(op:string, input:unknown) => request("/rpc", { v:1, op, input }) };
  }
  return { login, post, current, app };
}

test("no default credentials, replay, cross-site post or forwarded host", async () => {
  const { login, post, current, app } = await setup();
  expect((await post("/rpc", {})).status).toBe(401);
  expect((await post("/login", {})).status).toBe(401);
  const { cookie, request } = await login("Reader");
  expect((await post("/login", { code:current.Reader })).status).toBe(401);
  expect((await post("/rpc", {}, cookie, "https://example.org")).status).toBe(404);
  const fake = new Request(origin + "/health", { headers:{ host:"127.0.0.1:8061", forwarded:"unknown" } });
  expect((await app.fetch(fake)).status).toBe(404);
  expect((await post("/sparql", {}, cookie)).status).toBe(404);
  await request("/logout",{});
  expect((await post("/session",{},cookie)).status).toBe(401);
});

test("only explicit local demo can use pinned synthetic records", async () => {
  expect(() => demoMode({})).toThrow();
  expect(() => demoMode({ NODE_ENV:"production" },"--local")).toThrow();
  expect(() => demoMode({ PROCYON_CATALOG:"external" },"--socket")).toThrow();
  expect(demoMode({},"--local")).toBeUndefined();
  expect(demoMode({},"--socket")).toBe("/run/demo/app.sock");
  await expect(new MountedRelease(".local/releases","bad").read()).rejects.toThrow();
});

test("unsupported versions, raw queries and dataset overrides fail closed", async () => {
  const { login } = await setup();
  const { request } = await login("Reader");
  for (const cmd of [{ v:2,op:"catalog",input:{} },{ v:1,op:"update",input:{} },
    { v:1,op:"search",input:{ text:"", dataset:"b" } },{ v:1,op:"catalog",input:{ SERVICE:true } }]) {
    expect((await request("/rpc",cmd)).reason).toBe("invalid");
  }
});

test("same miss, scoped late releases and no hints across worker boundaries", async () => {
  const { login } = await setup(demoAccess(),["b"]);
  const a = await login("Reader"), b = await login("Reviewer"), c = await login("Visitor");
  const aa = await a.rpc("describe",{ id:"receptor027" });
  expect(aa.reason).toBe("not-found");
  expect(aa).toEqual(await a.rpc("describe",{ id:"invented" }));
  expect(aa.stale).toBe(aa.graphs.some((g:{staleAt:string}) => Date.parse(g.staleAt) < Date.now()));
  const visible = await b.rpc("describe",{ id:"receptor027" });
  expect(visible.data.item.id).toBe("receptor027");
  expect(visible.stale).toBe(true);
  expect((await c.rpc("catalog",{})).graphs).toEqual([]);
  expect(await c.rpc("describe",{ id:"target014" })).toEqual(await c.rpc("describe",{ id:"invented" }));
  expect(JSON.stringify(await a.rpc("catalog",{}))).not.toContain("facts");
});

test("views hold instructions only, respect private sharing and never restore lost access", async () => {
  let removed = false;
  const access: Access = { decide: who => removed ? Promise.resolve(denied()) : demoAccess().decide(who) };
  const { login } = await setup(access);
  const { request: a } = await login("Reader"), { request:b } = await login("Reviewer");
  const view = { seed:"target014", steps:[{ id:"receptor027", direction:"in", predicate:"recordedReceptor", pages:1 }],
    layout:"radial", table:true };
  const shared = await b("/views/save",{ shared:true, view });
  expect(shared.id).toMatch(/^[a-zA-Z0-9_-]{43}$/);
  expect(await a("/views/open", shared)).toEqual({ ...view, steps:[] });
  expect(await b("/views/open", shared)).toEqual(view);
  const privateLink = await b("/views/save",{ shared:false, view });
  const miss = await a("/views/open",{ id:"random" });
  expect(await a("/views/open",privateLink)).toEqual(miss);
  expect(await b("/views/save",{ shared:true, view:{...view, facts:[]} })).toEqual(miss);
  const restricted = await b("/views/save",{ shared:true, view:{...view, seed:"receptor027"} });
  expect(await a("/views/open",restricted)).toEqual(miss);
  removed = true;
  expect(await b("/views/open",shared)).toEqual(miss);
  expect((await b("/rpc",{ v:1,op:"catalog",input:{} })).graphs).toEqual([]);
});

test("the permission decision is rechecked after a query", async () => {
  let checks = 0;
  const { login,post } = await setup({ decide: async who => ++checks === 1 ? demoAccess().decide(who) : denied() });
  const { cookie } = await login("Reader");
  const result = await post("/rpc",{ v:1, op:"catalog",input:{} },cookie);
  expect(result.status).toBe(401);
  expect(await result.text()).not.toContain("graphs");
});

test("malformed identities and ambiguous catalogs fail closed", async () => {
  const who = { issuer:"urn:a", subject:"1" };
  const row = { ...who, graphs:["g"], capabilities:["read"], revision:"r" };
  expect(await new Catalog(async () => [row,row]).decide(who)).toEqual(denied());
  expect(await new Catalog(async () => [row]).decide({...who, issuer:"urn:b"})).toEqual(denied());
  expect(decision({...row, graphs:["*"]})).toEqual(denied());
});

test("interrupting a request retires its worker, subsequent requests can continue", async () => {
  const pool = new Pool(await demoSource().read(), []);
  cleanup.push(() => pool.close());
  const scope = denied();
  const job = { kind:"rpc", body:{ v:1,op:"catalog",input:{} } } as const;
  const controller = new AbortController();
  const pending = pool.run(scope,job,controller.signal);
  controller.abort();
  await expect(pending).rejects.toThrow("cancelled");
  expect(await pool.run(scope, job, new AbortController().signal)).toMatchObject({ complete:true });
});
