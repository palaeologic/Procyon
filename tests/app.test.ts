import { afterEach, describe, expect, test } from "bun:test";
import { EXTENDED, STANDARD, twoAudiences } from "../engine/fixture.ts";
import { readable } from "../engine/readable.ts";
import { NOTHING, resolve, type AccessProvider } from "../server/access.ts";
import type { View } from "../contract/session.ts";
import { clean, Directory, people, server } from "./setup.ts";

afterEach(clean);
const until = async (condition: () => Promise<boolean> | boolean) => {
  for (let i = 0; i < 100; i++) {
    if (await condition()) return;
    await Bun.sleep(20);
  }
  throw new Error("It never happened");
};
/** Everything a reply says, without the parts that differ between two moments. */
const comparable = (reply: unknown) => JSON.stringify(reply);

describe("signing in", () => {
  test("needs a code that works once, and signing out ends it on the server", async () => {
    const { codes, post, signIn } = server();
    for (const code of [undefined, "", "Reader", {}, ["x"]]) expect((await post("/sign-in", { code })).status).toBe(401);
    const code = codes.get("Reader");
    const reader = await signIn("Reader");
    expect((await post("/sign-in", { code })).status).toBe(401);
    expect(codes.get("Reader")).not.toBe(code);
    expect((await reader.call("/session")).status).toBe(200);
    await reader.call("/sign-out");
    expect((await reader.call("/session")).status).toBe(401);
  });

  test("is needed for everything except the page and the health checks", async () => {
    const { post, send } = server();
    for (const path of ["/session", "/rpc", "/views/list", "/views/open", "/views/save", "/views/remove", "/anything"]) {
      const response = await post(path, {});
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ mode: "demo", title: "Test" });
    }
    expect(await (await send("/health")).json()).toEqual({ ok: true });
    expect(await (await send("/ready")).json()).toEqual({ ok: true });
  });
});

test("other sites, other names, other methods and stray addresses get nothing", async () => {
  const { send, post, signIn } = server();
  const { cookie } = await signIn("Reader");
  const session = (headers: HeadersInit) => post("/session", {}, cookie, headers);
  expect((await session({})).status).toBe(200);
  expect((await session({ origin: "https://example.org" })).status).toBe(404);
  expect((await session({ host: "example.org" })).status).toBe(404);
  expect((await session({ "content-type": "text/plain" })).status).toBe(400);
  expect((await send("/session", { method: "POST", body: "{}", cookie })).status).toBe(404);
  expect((await send("/session", { method: "PUT", cookie })).status).toBe(404);
  expect((await send("/?id=t1", { cookie })).status).toBe(404);
  for (const path of ["/sparql", "/update", "/query", "/callback", "/../package.json"]) {
    expect((await send(path, { cookie })).status).toBe(404);
    expect((await post(path, { query: "SELECT * { ?s ?p ?o }" }, cookie)).status).toBe(404);
  }
});

test("every reply is private and locked down", async () => {
  const { send, signIn } = server();
  const { call } = await signIn("Reader");
  for (const response of [await send("/"), await call("/session"), await call("/rpc", {}), await send("/missing")]) {
    expect(response.headers.get("cache-control") ?? "no-store").toBe("no-store");
    if (response.headers.get("content-type")?.startsWith("application/json")) {
      expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");
      expect(response.headers.get("content-security-policy")).not.toContain("unsafe");
    }
  }
});

describe("readers with different access", () => {
  test("get only their own graphs, and the same answer for hidden and invented items", async () => {
    const { signIn } = server();
    const [reader, reviewer, visitor] = [await signIn("Reader"), await signIn("Reviewer"), await signIn("Visitor")];
    const hidden = await reader.ask("describe", { id: "secret" });
    expect(hidden.reason).toBe("not-found");
    expect(comparable(hidden)).toBe(comparable(await reader.ask("describe", { id: "ghost1" })));
    expect(await reviewer.ask("describe", { id: "secret" })).toMatchObject({ data: { item: { label: "Receptor 99" } } });
    expect((await reader.ask("search", { text: "receptor" })).total).toBe(4);
    expect((await reviewer.ask("search", { text: "receptor" })).total).toBe(5);
    expect(await visitor.ask("search", { text: "" })).toMatchObject({ graphs: [], total: 0, complete: true });
    expect(comparable(await visitor.ask("describe", { id: "t1" }))).toBe(comparable(await visitor.ask("describe", { id: "ghost" })));
    expect(await (await visitor.call("/session")).json()).toMatchObject({ capabilities: [] });
  });

  test("only hear about late graphs of their own", async () => {
    const directory = new Directory();
    directory.point({ late: ["b", "b-calculated"] });
    const { signIn } = server({ directory });
    const [reader, reviewer] = [await signIn("Reader"), await signIn("Reviewer")];
    expect((await reader.ask("catalog")).stale).toBe(false);
    const { stale, graphs } = await reviewer.ask("catalog");
    expect(stale).toBe(true);
    expect(graphs.filter(graph => graph.stale).map(graph => graph.id)).toEqual(["b", "b-calculated"]);
  });

  test("never share an index, even when one set contains the other", async () => {
    const { signIn, pool } = server();
    await (await signIn("Reader")).ask("catalog");
    await (await signIn("Reviewer")).ask("catalog");
    expect([...pool["slots"].keys()]).toEqual(["a a-calculated terms", "a a-calculated b b-calculated terms"]);
  });

  test("on a dedicated server, anyone with different access gets nothing at all", async () => {
    const { signIn } = server({ options: { isolation: "dedicated" } });
    const [reader, reviewer, visitor] = [await signIn("Reader"), await signIn("Reviewer"), await signIn("Visitor")];
    expect((await reviewer.ask("search", { text: "" })).total).toBeGreaterThan(0);
    expect(comparable(await reader.ask("search", { text: "" }))).toBe(comparable(await visitor.ask("search", { text: "" })));
  });
});

describe("removing access", () => {
  const switchable = () => {
    const state = { on: true, calls: 0, onCall: () => {} };
    const access: AccessProvider = { decide: async who => {
      state.calls++;
      state.onCall();
      return state.on ? resolve(people, who) : NOTHING;
    } };
    return { state, access };
  };

  test("works on the next request, for data and for saved views", async () => {
    const { state, access } = switchable();
    const { ask, call } = await server({ access }).signIn("Reader");
    const view: View = { v: 1, seed: "t1", steps: [], layout: "radial", table: false };
    const { id } = await (await call("/views/save", { view, shared: true })).json() as { id: string };
    const before = await (await call("/session")).json() as { revision: string };
    state.on = false;
    expect(await ask("describe", { id: "t1" })).toMatchObject({ graphs: [], reason: "not-found" });
    expect((await call("/views/open", { id })).status).toBe(404);
    expect((await call("/views/list")).status).toBe(404);
    expect((await (await call("/session")).json() as { revision: string }).revision).not.toBe(before.revision);
  });

  test("while an answer is being worked out means nobody gets it", async () => {
    const { state, access } = switchable();
    const { call } = await server({ access }).signIn("Reader");
    state.calls = 0;
    state.onCall = () => { if (state.calls === 2) state.on = false; };
    const response = await call("/rpc", { v: 1, op: "catalog", input: {} });
    expect(response.status).toBe(401);
    expect(await response.text()).not.toContain("graphs");
  });

  test("that can't be checked stops the answer", async () => {
    const { signIn, log } = server({ access: { decide: () => Promise.reject(new Error("t1 is a secret")) } });
    const { ask, call } = await signIn("Reader");
    expect(await ask("catalog")).toMatchObject({ reason: "unavailable", graphs: [] });
    expect((await call("/session")).status).toBe(503);
    expect(log.map(entry => entry.event)).toEqual(["request-failed", "request-failed"]);
    expect(JSON.stringify(log)).not.toContain("secret");
  });
});

describe("saved views", () => {
  const view: View = {
    v: 1, seed: "t1", layout: "layers", table: true,
    steps: [
      { id: "t1", predicate: "recorded", direction: "out", pages: 1 },
      { id: "secret", predicate: "recorded", direction: "in", pages: 1 },
    ],
    positions: { r1: [10, -20], secret: [0, 0] }, hidden: ["r2", "secret"], evidence: "b-calculated/t1/associated/secret",
  };

  test("replay what the person opening them may see, and drop the rest without a word", async () => {
    const { signIn } = server();
    const [reader, reviewer] = [await signIn("Reader"), await signIn("Reviewer")];
    const saved = await (await reviewer.call("/views/save", { view, shared: true })).json() as { id: string };
    expect(saved.id).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await (await reviewer.call("/views/open", saved)).json()).toEqual(view);
    expect(await (await reader.call("/views/open", saved)).json()).toEqual({
      v: 1, seed: "t1", layout: "layers", table: true, steps: [view.steps[0]], positions: { r1: [10, -20] }, hidden: ["r2"],
    });
  });

  test("that are private, missing or start somewhere hidden all give the same answer", async () => {
    const { signIn } = server();
    const [reader, reviewer] = [await signIn("Reader"), await signIn("Reviewer")];
    const save = async (input: unknown) => await (await reviewer.call("/views/save", input)).json() as { id: string };
    const answers = await Promise.all([
      await save({ view, shared: false }), await save({ view: { ...view, seed: "secret" }, shared: true }), { id: "x".repeat(43) },
    ].map(async input => {
      const response = await reader.call("/views/open", input);
      return [response.status, await response.text()];
    }));
    expect(new Set(answers.map(comparable)).size).toBe(1);
    expect(answers[0][0]).toBe(404);
  });

  test("hold instructions only, and can't be used to find out what exists", async () => {
    const { signIn } = server();
    const { call } = await signIn("Reader");
    for (const extra of [{ facts: [] }, { labels: ["x"] }, { steps: [{ ...view.steps[0], count: 26 }] }, { layout: "spiral" }, { v: 2 },
      { steps: Array(201).fill(view.steps[0]) }, { steps: [{ ...view.steps[0], pages: 81 }] }, { positions: { r1: ["a", 0] } }]) {
      expect((await call("/views/save", { view: { ...view, ...extra }, shared: false })).status).toBe(404);
    }
    const { id } = await (await call("/views/save", { view, shared: false })).json() as { id: string };
    expect(JSON.stringify(await (await call("/views/open", { id })).json())).not.toContain("secret");
  });

  test("are listed by what their start is called now, and only to their owner, who can remove them", async () => {
    const { signIn } = server();
    const [reader, reviewer] = [await signIn("Reader"), await signIn("Reviewer")];
    const { id } = await (await reader.call("/views/save", { view, shared: true })).json() as { id: string };
    expect(await (await reader.call("/views/list")).json()).toEqual([
      { id, label: "Target 1", steps: 1, shared: true, savedAt: expect.any(String) },
    ]);
    expect(await (await reviewer.call("/views/list")).json()).toEqual([]);
    await reviewer.call("/views/remove", { id });
    expect((await reviewer.call("/views/open", { id })).status).toBe(200);
    await reader.call("/views/remove", { id });
    expect((await reviewer.call("/views/open", { id })).status).toBe(404);
  });

  test("need the matching capability", async () => {
    const access: AccessProvider = { decide: who => Promise.resolve(resolve({ ...people, roles: { scientist: ["read"], steward: ["read"] } }, who)) };
    const { call, ask } = await server({ access }).signIn("Reader");
    expect((await call("/views/save", { view, shared: false })).status).toBe(404);
    expect((await call("/views/list")).status).toBe(404);
    expect((await ask("changes")).reason).toBe("not-found");
  });
});

describe("a new release", () => {
  const second = () => twoAudiences(drafts => {
    drafts[1].items!.r3 = { label: "Receptor 3", type: "Receptor" };
    drafts[1].facts!.push(["t1", "recorded", "r3"]);
    drafts[1].entry = { ...drafts[1].entry, version: "2" };
  });

  test("goes live by itself, and an old page is told to refresh", async () => {
    const { directory, signIn, log } = server();
    const reader = await signIn("Reader");
    const { snapshot, total } = await reader.ask("search", { text: "receptor" });
    directory.write(second());
    await until(async () => (await reader.ask("search", { text: "receptor" })).total === total! + 1);
    const old = await (await reader.call("/rpc", { v: 1, op: "catalog", input: {}, snapshot })).json();
    expect(old).toMatchObject({ reason: "expired" });
    expect(await reader.ask("changes", { id: "t1" })).toMatchObject({ total: 1, data: { changes: [{ change: "Added" }] } });
    expect(log).toEqual([{ event: "release-changed", detail: undefined }]);
  });

  test("of hidden graphs only leaves a reader's index, version and answers alone", async () => {
    const { directory, signIn, pool } = server();
    const reader = await signIn("Reader");
    const before = [await reader.ask("catalog"), await reader.ask("changes")];
    const index = pool["slots"].get("a a-calculated terms")!.live;
    directory.write(twoAudiences(drafts => { drafts[3].items!.secret.label = "Renamed"; }));
    const reviewer = await signIn("Reviewer");
    expect((await reviewer.ask("search", { text: "renamed" })).total).toBe(1);
    expect([await reader.ask("catalog"), await reader.ask("changes")]).toEqual(before);
    expect(pool["slots"].get("a a-calculated terms")!.live).toBe(index);
  });

  test("with a broken file leaves the last good one live, and only its readers see it as stale", async () => {
    const { directory, signIn, log } = server();
    const [reader, reviewer] = [await signIn("Reader"), await signIn("Reviewer")];
    await reader.ask("catalog");
    await reviewer.ask("catalog");
    const broken = twoAudiences(drafts => { drafts[3].facts!.pop(); });
    const [entry] = broken.manifest.graphs.filter(graph => graph.id === "b");
    broken.files.get(entry.sha256)!.facts[0] = 999;
    directory.write(broken);
    await until(async () => (await reviewer.ask("catalog")).stale);
    expect((await reviewer.ask("search", { text: "" })).data).toBeDefined();
    expect((await reader.ask("catalog")).stale).toBe(false);
    expect(log.map(({ event }) => event)).toContain("graphs-refused");
  });

  test("that is damaged or not approved never goes live", async () => {
    const { directory, signIn, log } = server();
    const { ask } = await signIn("Reader");
    const before = await ask("catalog");
    directory.point({ current: "0".repeat(64) });
    expect(await ask("catalog")).toEqual(before);
    directory.write(second(), {}, graphs => { graphs.push(graphs[0]); });
    expect(await ask("catalog")).toEqual(before);
    expect(log.map(({ event }) => event)).toContain("release-refused");

    const pinned = new Directory();
    const pins = pinned.path + "/pins";
    await Bun.write(pins, "# Nothing approved yet\n");
    await expect(server({ directory: pinned, trust: { pins } }).send("/ready").then(response => response.status)).resolves.toBe(503);
    await Bun.write(pins, `# Approved today\n${pinned["active"].current} # first\n`);
    const approved = server({ directory: pinned, trust: { pins } });
    expect((await approved.send("/ready")).status).toBe(200);
  });

  test("can withdraw a graph at once, with everything calculated from it", async () => {
    const { directory, signIn } = server();
    const reviewer = await signIn("Reviewer");
    expect((await reviewer.ask("describe", { id: "secret" })).data).toBeDefined();
    directory.point({ quarantined: ["b"] });
    expect(await reviewer.ask("describe", { id: "secret" })).toMatchObject({ reason: "not-found" });
    expect((await reviewer.ask("catalog")).graphs.map(graph => graph.id)).toEqual(["terms", "a", "a-calculated"]);
  });
});

describe("under load", () => {
  test("a cancelled request leaves the index in place", async () => {
    const { signIn, pool } = server();
    const { ask, call } = await signIn("Reader");
    await ask("catalog");
    const index = pool["slots"].get("a a-calculated terms")!.live;
    for (let i = 0; i < 20; i++) {
      const leave = new AbortController();
      const asked = call("/rpc", { v: 1, op: "search", input: { text: "r" + i } }, leave.signal).catch(() => undefined);
      queueMicrotask(() => leave.abort());
      await asked;
    }
    expect((await ask("search", { text: "receptor" })).total).toBe(4);
    expect(pool["slots"].get("a a-calculated terms")!.live).toBe(index);
  });

  test("one person can wait for four answers at a time, and asking who they are still works", async () => {
    const { signIn } = server();
    const { ask, call } = await signIn("Reader");
    const replies = await Promise.all([...Array.from({ length: 6 }, () => ask("catalog")), call("/session").then(response => response.status)]);
    expect(replies.filter(reply => typeof reply === "object" && reply.reason === "busy")).toHaveLength(2);
    expect(replies.at(-1)).toBe(200);
  });

  test("a worker that stops is replaced", async () => {
    const { signIn, pool, log } = server();
    const { ask } = await signIn("Reader");
    await ask("catalog");
    pool["slots"].get("a a-calculated terms")!.live!.stop("Test");
    expect((await ask("catalog")).complete).toBe(true);
    expect(log).toEqual([{ event: "worker-stopped", detail: "Test" }]);
  });

  test("indexes load one after another, and one that is given up doesn't hold up the next", async () => {
    const { pool, directory } = server();
    const start = (...granted: string[]) => {
      pool.prepare({ graphs: readable(directory.live.manifest, granted), late: [] });
      return [...pool["slots"].values()].at(-1)!.next!;
    };
    const [first, second] = [start(...EXTENDED), start(...STANDARD)];
    let early = true;
    void second.ready.then(() => expect(early).toBe(false));
    await first.ready;
    early = false;
    await second.ready;

    const [given, next] = [start("terms"), start("terms", "b")];
    given.stop();
    await next.ready;
  });

  test("an index that nobody uses makes room for another", async () => {
    const { signIn, pool } = server({ pool: { most: 1 } });
    const [reader, reviewer] = [await signIn("Reader"), await signIn("Reviewer")];
    for (const person of [reader, reviewer, reader]) expect((await person.ask("catalog")).complete).toBe(true);
    expect(pool["slots"].size).toBe(1);
  });
});
