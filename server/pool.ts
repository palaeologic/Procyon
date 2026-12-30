import type { GraphEntry, Policy } from "../contract/release.ts";
import type { Reason } from "../contract/explorer.ts";
import { digest } from "../engine/digest.ts";
import { earlier } from "../engine/readable.ts";
import type { Report } from "./log.ts";
import { token } from "./sessions.ts";
import type { FromWorker, Job, Setup, ToWorker } from "./worker.ts";

/** Why there is no answer. Nothing else about the failure leaves the server. */
export class Refused extends Error {
  constructor(readonly reason: Reason) {
    super(reason);
  }
}

/** The graphs one reader may see now, and which of those are known to be late. */
export interface Plan { graphs: GraphEntry[]; late: string[] }

/** Who answers, once it is settled who may read what: a pool of indexes, or live databases. */
export interface Answers {
  /** Gets ready for what someone is about to ask. */
  prepare(plan: Plan): void;
  /** The answer as JSON. It is about these graphs and no others. */
  run(plan: Plan, job: Job, signal?: AbortSignal): Promise<string>;
}

export interface PoolOptions {
  file: (sha256: string) => string;
  policy: Policy;
  report: Report;
  /** Milliseconds one answer may take, and how long an unused index is kept. */
  deadline?: number;
  idle?: number;
  /** Sets of graphs held at once, and answers waiting for one of them. */
  most?: number;
  queue?: number;
}

const GRACE = 1500;
/** Longest that one index may keep others from loading. */
const TURN = 60_000;
const FILE = import.meta.url.endsWith(".ts") ? "./worker.ts" : "./worker.js";

/** One running worker, seen from the main thread. */
class Handle {
  readonly ready: Promise<void>;
  /** Loaded, or never going to be. */
  readonly settled: Promise<void>;
  private settle!: () => void;
  used = Date.now();
  private readonly worker = new Worker(new URL(FILE, import.meta.url));
  private readonly cancelled = new Int32Array(new SharedArrayBuffer(256 * 4));
  private readonly waiting = new Map<number, { resolve: (body: string) => void; reject: (error: Error) => void }>();
  private next = 1;
  private retiring = false;
  private ended = false;

  /** It loads when its `turn` has come. */
  constructor(readonly key: string, readonly graphs: GraphEntry[], options: PoolOptions, turn: Promise<unknown>,
              private readonly stopped: (crash?: string) => void) {
    const before = earlier(graphs);
    const files = [...graphs, ...before.flatMap(group => group.graphs)].map(({ sha256 }) => [sha256, options.file(sha256)]);
    const setup: Setup = {
      graphs, earlier: before, files: Object.fromEntries(files), policy: options.policy, secret: token(), cancelled: this.cancelled,
    };
    this.settled = new Promise(resolve => { this.settle = resolve; });
    this.ready = new Promise((resolve, reject) => {
      this.worker.onmessage = ({ data }: { data: FromWorker }) => {
        if ("ready" in data) return resolve();
        if ("failed" in data) return reject(new Error(data.failed));
        const job = this.waiting.get(data.id);
        if ("error" in data) options.report("answer-failed", data.error);
        if ("body" in data) job?.resolve(data.body);
        else job?.reject(new Refused("unavailable"));
      };
      this.worker.onerror = event => {
        event.preventDefault();
        reject(new Error("The worker stopped while loading"));
        this.stop("The worker stopped");
      };
    });
    this.ready.then(this.settle, this.settle);
    void turn.then(() => { if (!this.ended) this.send({ setup }); });
  }

  get busy() {
    return this.waiting.size;
  }

  private send(message: ToWorker) {
    this.worker.postMessage(message);
  }

  run(job: Job, late: string[], until: number, signal?: AbortSignal): Promise<string> {
    const id = this.next++;
    this.used = Date.now();
    return new Promise<string>((resolve, reject) => {
      const finish = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", leave);
        this.waiting.delete(id);
        this.used = Date.now();
        if (this.retiring && !this.waiting.size) this.stop();
      };
      // The worker watches the clock itself. This is for one that no longer responds.
      const timer = setTimeout(() => {
        reject(new Refused("timeout"));
        this.stop("The worker stopped responding");
      }, until - Date.now() + GRACE);
      // The reader stops waiting at once. The worker sees the mark and moves on to the next job.
      const leave = () => {
        Atomics.store(this.cancelled, id % this.cancelled.length, id);
        finish();
        reject(new Refused("cancelled"));
      };
      this.waiting.set(id, {
        resolve: body => { finish(); resolve(body); },
        reject: error => { finish(); reject(error); },
      });
      signal?.addEventListener("abort", leave, { once: true });
      this.send({ id, job, until, late });
    });
  }

  /** Finishes what it has, then stops. */
  retire() {
    this.retiring = true;
    if (!this.waiting.size) this.stop();
  }

  stop(crash?: string) {
    this.ended = true;
    this.settle();
    this.worker.terminate();
    for (const { reject } of [...this.waiting.values()]) reject(new Refused("unavailable"));
    this.stopped(crash);
  }
}

/** The live index for one set of graphs, and the one about to take over after a release. */
interface Slot { live?: Handle; next?: Handle; failed?: { key: string; until: number } }

/**
 * Keeps one index per exact set of graphs and never lets two sets share one. A new version
 * takes over when it is ready. If it can't be used, the last good one stays, marked stale.
 */
export class Pool implements Answers {
  private readonly slots = new Map<string, Slot>();
  /** Loading takes several times the memory of a finished index, so they load one after another. */
  private loading: Promise<unknown> = Promise.resolve();
  private readonly timer: ReturnType<typeof setInterval>;
  private readonly options: Required<PoolOptions>;

  constructor(options: PoolOptions) {
    this.options = { deadline: 3000, idle: 600_000, most: 16, queue: 64, ...options };
    this.timer = setInterval(() => this.sweep(), 30_000);
    this.timer.unref();
  }

  close() {
    clearInterval(this.timer);
    for (const { live, next } of this.slots.values()) for (const handle of [live, next]) handle?.stop();
  }

  /** Starts loading what someone is about to need. */
  prepare(plan: Plan) {
    try { this.choose(plan); } catch { /* They will see why when they ask. */ }
  }

  async run(plan: Plan, job: Job, signal?: AbortSignal): Promise<string> {
    const until = Date.now() + this.options.deadline;
    if (signal?.aborted) throw new Refused("cancelled");
    const { handle, late } = this.choose(plan);
    if (handle.busy >= this.options.queue) throw new Refused("busy");
    await this.whenReady(handle, until, signal);
    return handle.run(job, late, until, signal);
  }

  private whenReady(handle: Handle, until: number, signal?: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
      const settle = (act: () => void) => () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", leave);
        act();
      };
      const timer = setTimeout(() => reject(new Refused("starting")), until - Date.now());
      const leave = settle(() => reject(new Refused("cancelled")));
      signal?.addEventListener("abort", leave, { once: true });
      handle.ready.then(settle(resolve), settle(() => reject(new Refused("unavailable"))));
    });
  }

  private choose({ graphs, late }: Plan): { handle: Handle; late: string[] } {
    const set = graphs.map(graph => graph.id).join(" ");
    const key = digest(JSON.stringify(graphs));
    let slot = this.slots.get(set);
    if (!slot) this.slots.set(set, slot = {});
    if (slot.live?.key === key) return { handle: slot.live, late };
    const failed = slot.failed?.key === key && slot.failed.until > Date.now();
    if (!failed && slot.next?.key !== key) this.start(slot, set, key, graphs);
    if (slot.live) {
      const known = new Set(slot.live.graphs.map(graph => graph.sha256));
      const behind = failed ? graphs.filter(graph => !known.has(graph.sha256)).map(graph => graph.id) : [];
      return { handle: slot.live, late: [...late, ...behind] };
    }
    if (!slot.next) throw new Refused("unavailable");
    return { handle: slot.next, late };
  }

  private start(slot: Slot, set: string, key: string, graphs: GraphEntry[]) {
    this.makeRoom();
    slot.next?.retire();
    const handle: Handle = new Handle(key, graphs, this.options, this.loading, crash => {
      if (crash) this.options.report("worker-stopped", crash);
      if (slot.live === handle) slot.live = undefined;
      if (slot.next === handle) slot.next = undefined;
      if (!slot.live && !slot.next && !slot.failed) this.slots.delete(set);
    });
    slot.next = handle;
    this.loading = this.loading.then(() => Promise.race([handle.settled, new Promise(resolve => setTimeout(resolve, TURN).unref())]));
    handle.ready.then(() => {
      if (slot.next !== handle) return;
      const { live } = slot;
      slot.live = handle;
      slot.next = slot.failed = undefined;
      live?.retire();
    }, (error: Error) => {
      this.options.report("graphs-refused", error.message);
      slot.failed = { key, until: Date.now() + 30_000 };
      handle.stop();
    });
  }

  /** Lets go of the index nobody has used for longest. One that is answering is never taken away. */
  private makeRoom() {
    const handles = [...this.slots.values()].flatMap(({ live, next }) => [live, next]).filter(handle => handle !== undefined);
    if (handles.length < this.options.most) return;
    const [oldest] = handles.filter(handle => !handle.busy).sort((a, b) => a.used - b.used);
    if (!oldest) throw new Refused("busy");
    oldest.stop();
  }

  private sweep() {
    const before = Date.now() - this.options.idle;
    for (const [set, { live, next, failed }] of this.slots) {
      if (live && !live.busy && live.used < before) live.stop();
      if (!live && !next && failed && failed.until < Date.now()) this.slots.delete(set);
    }
  }
}
