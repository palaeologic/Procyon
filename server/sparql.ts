/** Hands SPARQL to one process per exact set of graphs, and stops what takes too long or too much. */
import { fileURLToPath } from "node:url";
import type { Reason } from "../contract/explorer.ts";
import type { Policy } from "../contract/release.ts";
import { digest } from "../engine/digest.ts";
import type { Answer, Question, RdfGraph } from "../engine/sparql.ts";
import type { Report } from "./log.ts";
import { Refused, type Plan } from "./pool.ts";
import type { FromProcess, ToProcess } from "./sparql-process.ts";

export interface SparqlOptions {
  /** Path of a released RDF file, by its digest. */
  file: (sha256: string) => string;
  policy: Policy;
  report: Report;
  /** Milliseconds one query may take, may wait for its turn, and how long unused data stays loaded. */
  deadline?: number;
  patience?: number;
  idle?: number;
  /** Sets of graphs loaded at once, and questions waiting for one of them. */
  most?: number;
  queue?: number;
}

const FILE = fileURLToPath(new URL(import.meta.url.endsWith(".ts") ? "./sparql-process.ts" : "./sparql-process.js", import.meta.url));
/** A query that someone gives up on usually ends soon by itself. That is quicker than loading everything again. */
const GRACE = 500;
const AGAIN = 30_000;

type Job = Exclude<ToProcess, { graphs: unknown }>;
interface Asked { job: Job; answer: (message: FromProcess) => void; refuse: (reason: Reason) => void }

/** One set of graphs in a process of its own, which answers one question after another. */
class Dataset {
  used = Date.now();
  /** Since when its files are known to be unusable. */
  failed?: number;
  private child?: Bun.Subprocess;
  private ready = false;
  private ended = false;
  private retiring = false;
  private readonly queue: Asked[] = [];
  private current?: Asked;
  private timer?: ReturnType<typeof setTimeout>;

  constructor(readonly key: string, private readonly graphs: RdfGraph[], private readonly options: Required<SparqlOptions>) {
    this.start();
  }

  get waiting() {
    return this.queue.length + (this.current ? 1 : 0);
  }

  ask(job: Job, signal?: AbortSignal): Promise<FromProcess> {
    return new Promise((resolve, reject) => {
      const asked: Asked = { job, answer: resolve, refuse: reason => reject(new Refused(reason)) };
      const giveUp = (reason: Reason) => {
        const place = this.queue.indexOf(asked);
        if (place >= 0) this.queue.splice(place, 1);
        asked.refuse(reason);
      };
      signal?.addEventListener("abort", () => {
        giveUp("cancelled");
        if (this.current === asked) this.allow(GRACE);
      }, { once: true });
      setTimeout(() => { if (this.queue.includes(asked)) giveUp("starting"); }, this.options.patience).unref();
      this.queue.push(asked);
      this.next();
    });
  }

  /** It gets no settings and no secrets, and has nowhere to write. */
  private start() {
    this.ready = false;
    try {
      const child: Bun.Subprocess = this.child = Bun.spawn([process.execPath, "--no-install", "--no-env-file", FILE], {
        env: { BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" }, stdio: ["ignore", "ignore", "ignore"],
        ipc: (message: FromProcess) => { if (child === this.child) this.hear(message); },
        onExit: () => { if (child === this.child && !this.ended) this.hear(this.ready ? { broken: true } : { failed: "SPARQL stopped while loading" }); },
      });
      const files = Object.fromEntries(this.graphs.map(({ rdf }) => [rdf, this.options.file(rdf)]));
      child.send({ graphs: this.graphs, files, policy: this.options.policy } satisfies ToProcess);
    } catch {
      // The computer or the container may have no room for one more process.
      this.fail("SPARQL can't be started");
    }
  }

  private hear(message: FromProcess) {
    if ("failed" in message) return this.fail(message.failed);
    if ("broken" in message) return this.restart("budget");
    if ("ready" in message) this.ready = true;
    else this.settle(asked => asked.answer(message));
    this.next();
  }

  private fail(why: string) {
    this.failed = Date.now();
    this.options.report("graphs-refused", why);
    this.stop();
  }

  private next() {
    if (!this.ready || this.current || !this.queue.length) return;
    this.current = this.queue.shift()!;
    this.allow(this.options.deadline);
    this.child!.send(this.current.job);
  }

  private allow(milliseconds: number) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.restart("timeout"), milliseconds);
  }

  private settle(act: (asked: Asked) => void) {
    clearTimeout(this.timer);
    if (this.current) act(this.current);
    this.current = undefined;
    this.used = Date.now();
    if (this.retiring && !this.queue.length) this.stop();
  }

  /** The only way to end a query. Those that wait are asked again as soon as everything is loaded again. */
  private restart(reason: "timeout" | "budget") {
    this.options.report("query-stopped", reason === "timeout" ? "It took too long" : "It needed too much memory");
    this.child!.kill("SIGKILL");
    this.settle(asked => asked.refuse(reason));
    if (!this.ended) this.start();
  }

  /** Answers what was asked so far, then stops. */
  retire() {
    this.retiring = true;
    if (!this.waiting) this.stop();
  }

  stop() {
    this.ended = true;
    clearTimeout(this.timer);
    this.child?.kill("SIGKILL");
    for (const asked of [...this.queue.splice(0), ...this.current ? [this.current] : []]) asked.refuse("unavailable");
  }
}

export class SparqlPool {
  private readonly datasets = new Map<string, Dataset>();
  private readonly timer: ReturnType<typeof setInterval>;
  private readonly options: Required<SparqlOptions>;

  constructor(options: SparqlOptions) {
    this.options = { deadline: 10_000, patience: 15_000, idle: 300_000, most: 4, queue: 16, ...options };
    this.timer = setInterval(() => this.sweep(), 30_000);
    this.timer.unref();
  }

  async ask(plan: Plan, question: Question, signal?: AbortSignal): Promise<Answer> {
    const message = await this.choose(plan).ask({ question }, signal);
    return (message as Extract<FromProcess, { answer: Answer }>).answer;
  }

  /** Those of these addresses that this reader's graphs say something about. */
  async known(plan: Plan, iris: string[], signal?: AbortSignal): Promise<string[]> {
    const message = await this.choose(plan).ask({ iris }, signal);
    return (message as Extract<FromProcess, { known: string[] }>).known;
  }

  close() {
    clearInterval(this.timer);
    for (const dataset of this.datasets.values()) dataset.stop();
    this.datasets.clear();
  }

  /** Always what is live now. An earlier version finishes what it was asked, and no more. */
  private choose(plan: Plan): Dataset {
    const graphs = plan.graphs.map(({ id, iri, role, rdf }): RdfGraph => ({ id, iri, role, rdf }));
    const set = graphs.map(graph => graph.id).join(" "), key = digest(JSON.stringify(graphs));
    let dataset = this.datasets.get(set);
    if (dataset && (dataset.key !== key || dataset.failed && dataset.failed + AGAIN < Date.now())) {
      dataset.retire();
      this.datasets.delete(set);
      dataset = undefined;
    }
    if (!dataset) {
      this.makeRoom();
      this.datasets.set(set, dataset = new Dataset(key, graphs, this.options));
    }
    if (dataset.failed) throw new Refused("unavailable");
    if (dataset.waiting >= this.options.queue) throw new Refused("busy");
    return dataset;
  }

  private makeRoom() {
    if (this.datasets.size < this.options.most) return;
    const [oldest] = [...this.datasets].filter(([, { waiting }]) => !waiting).sort(([, a], [, b]) => a.used - b.used);
    if (!oldest) throw new Refused("busy");
    this.drop(...oldest);
  }

  private sweep() {
    for (const [set, dataset] of this.datasets) if (!dataset.waiting && dataset.used + this.options.idle < Date.now()) this.drop(set, dataset);
  }

  private drop(set: string, dataset: Dataset) {
    dataset.stop();
    this.datasets.delete(set);
  }
}
