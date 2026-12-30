import type { Bundle } from "../snapshot.ts";
import type { View } from "../views.ts";
import { sha, token, type Decision } from "./access.ts";

export interface Init {
  kind: "init";
  current: Bundle;
  previous?: Bundle;
  graphs: string[];
  prohibited: string[];
  secret: string;
}
export type Job = { kind:"rpc"; body: unknown } | { kind:"view"; view: View; saving: boolean }
  | { kind:"changes"; id: string };

type Slot = { worker: Worker; busy: boolean; touched: number; key: string };
export class Limited extends Error {
  constructor(public reason: "busy" | "timeout" | "cancelled") { super(reason); }
}

/** No worker ever accepts another scope. Terminating one interrupts CPU work
 * without cancelling another reader's query. Idle indexes expire after 60s. */
export class Pool {
  private slots = new Set<Slot>();
  private secret = token();
  private timer = setInterval(() => {
    for (const slot of this.slots) if (!slot.busy && slot.touched < Date.now() - 60_000) this.drop(slot);
  }, 10_000).unref();
  constructor(private bundles: { current: Bundle; previous?: Bundle }, private prohibited: string[]) {}
  close() {
    clearInterval(this.timer);
    for (const slot of this.slots) this.drop(slot);
  }
  private drop(slot: Slot) {
    this.slots.delete(slot);
    slot.worker.terminate();
  }
  private acquire(access: Decision) {
    const key = sha(JSON.stringify([access.graphs, access.revision, access.capabilities]));
    let slot = [...this.slots].find(s => !s.busy && s.key === key);
    if (!slot) {
      if (this.slots.size >= 16) throw new Limited("busy");
      const scoped = (b: Bundle) => ({ ...b, rdfChecksum: "",
        graphs: b.graphs.filter(g => access.graphs.includes(g.id) && g.state === "released") });
      const init: Init = { kind: "init", graphs: access.graphs, prohibited: this.prohibited,
        secret: sha(this.secret + key), current: scoped(this.bundles.current),
        previous: access.capabilities.includes("history") && this.bundles.previous
          ? scoped(this.bundles.previous) : undefined };
      const worker = new Worker(new URL("./worker.ts", import.meta.url));
      slot = { worker, key, busy: false, touched: Date.now() };
      this.slots.add(slot);
      worker.postMessage(init);
    }
    slot.busy = true;
    return slot;
  }
  async run<T>(access: Decision, job: Job, signal: AbortSignal): Promise<T> {
    if (signal.aborted) throw new Limited("cancelled");
    const slot = this.acquire(access);
    const worker = slot.worker;
    return new Promise<T>((resolve, reject) => {
      const abort = () => fail(new Limited("cancelled"));
      const timer = setTimeout(() => fail(new Limited("timeout")), 3000);
      const done = () => {
        signal.removeEventListener("abort", abort);
        clearTimeout(timer);
        worker.onmessage = worker.onerror = null;
        slot.busy = false;
        slot.touched = Date.now();
      };
      const fail = (error: Error) => {
        done();
        this.drop(slot);
        reject(error);
      };
      signal.addEventListener("abort", abort, { once: true });
      worker.onerror = (e) => { e.preventDefault(); fail(Error("Worker stopped")); };
      worker.onmessage = ({ data }) => {
        if (data.error) return fail(Error("Unusable request or release"));
        done();
        resolve(data.result);
      };
      worker.postMessage(job);
    });
  }
}
