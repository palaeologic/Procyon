/**
 * One worker answers for one exact set of graphs. It opens only their files, so nothing
 * hidden from its readers is ever in its memory, and it shares no queue with other sets.
 */
import { readFileSync } from "node:fs";
import type { GraphEntry, Policy } from "../contract/release.ts";
import type { SavedView, View } from "../contract/session.ts";
import { digest } from "../engine/digest.ts";
import { Engine } from "../engine/index.ts";
import { load, UnusableRelease } from "../engine/load.ts";
import type { Earlier } from "../engine/readable.ts";
import { Run } from "../engine/run.ts";
import type { Scope } from "../engine/scope.ts";
import { visible } from "../engine/view.ts";
import { whereabouts } from "./log.ts";
import type { StoredView } from "./views.ts";

export interface Setup {
  graphs: GraphEntry[];
  earlier: Earlier[];
  /** Paths of the files above, by digest. */
  files: Record<string, string>;
  policy: Policy;
  secret: string;
  /** Holds the number of each cancelled job, in the place its number falls on. */
  cancelled: Int32Array;
}
export type Job =
  | { kind: "ask"; request: unknown }
  | { kind: "view"; view: View }
  | { kind: "views"; views: StoredView[] };
export type ToWorker = { setup: Setup } | { id: number; job: Job; until: number; late: string[] };
export type FromWorker = { ready: true } | { failed: string } | { id: number; body: string } | { id: number; error: string };

const channel = self as unknown as {
  onmessage: (event: { data: ToWorker }) => void;
  postMessage: (message: FromWorker) => void;
};

let setup: Setup, engine: Engine;
let history: { until: number; scopes: { scope: Scope; compare: string[] }[] } | undefined;

function open(graphs: GraphEntry[]) {
  return load(graphs.map(entry => {
    const data = readFileSync(setup.files[entry.sha256]);
    if (digest(data) !== entry.sha256) throw new UnusableRelease(entry.id + ": the file doesn't match its digest");
    return { entry, file: JSON.parse(data.toString()) };
  }), setup.policy);
}

/** Earlier versions take as much memory as the live one, so they are only kept while in use. */
function earlier() {
  if (!history) {
    history = { until: 0, scopes: setup.earlier.map(({ graphs, compare }) => ({ scope: open(graphs), compare })) };
    const timer = setInterval(() => {
      if (history!.until > Date.now()) return;
      history = undefined;
      clearInterval(timer);
    }, 30_000);
  }
  history.until = Date.now() + 120_000;
  return history.scopes;
}

function perform(job: Job, run: Run, late: string[]): unknown {
  if (job.kind === "ask") return engine.answer(job.request, run, late);
  if (job.kind === "view") return visible(engine.scope, job.view) ?? null;
  return job.views.flatMap(({ id, view, shared, savedAt }): SavedView[] => {
    const seen = visible(engine.scope, view);
    if (!seen) return [];
    return [{ id, label: engine.scope.item(engine.scope.find(seen.seed)!).label, steps: seen.steps.length, shared, savedAt }];
  });
}

channel.onmessage = ({ data }) => {
  if ("setup" in data) {
    setup = data.setup;
    try {
      engine = new Engine(open(setup.graphs), setup.secret, earlier);
      channel.postMessage({ ready: true });
    } catch (error) {
      channel.postMessage({ failed: error instanceof UnusableRelease ? error.message : whereabouts(error) });
    }
    return;
  }
  const { id, job, until, late } = data;
  const { cancelled } = setup;
  const run = new Run(performance.now() + until - Date.now(), () => Atomics.load(cancelled, id % cancelled.length) === id);
  try {
    channel.postMessage({ id, body: JSON.stringify(perform(job, run, late)) });
  } catch (error) {
    channel.postMessage({ id, error: error instanceof UnusableRelease ? error.message : whereabouts(error) });
  }
};
