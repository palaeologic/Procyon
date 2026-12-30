import type { Inputs, Op, Reply } from "../contract/explorer";

/** Fewer than the server allows one person, so a quick reader never hears "busy" because of themselves. */
const AT_ONCE = 3;
let active = 0;
const waiting: (() => void)[] = [];

export class Failed extends Error {
  constructor(readonly status: number) {
    super("Request failed");
  }
}

/** Fired when the server no longer recognises this reader, or their access has changed. */
export const ACCESS_CHANGED = "procyon-access-changed";

export async function post<T>(path: string, input: unknown = {}, signal?: AbortSignal): Promise<T> {
  while (active >= AT_ONCE) await new Promise<void>(resolve => waiting.push(resolve));
  signal?.throwIfAborted();
  active++;
  try {
    const limit = AbortSignal.timeout(10_000);
    const response = await fetch(path, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input),
      signal: signal ? AbortSignal.any([signal, limit]) : limit,
    });
    if (response.status === 401) window.dispatchEvent(new Event(ACCESS_CHANGED));
    if (!response.ok) throw new Failed(response.status);
    return response.status === 204 ? undefined as T : await response.json() as T;
  } finally {
    active--;
    waiting.shift()?.();
  }
}

const RETRY = 1200;

/** Asks one question. While the server is still getting this reader's data ready, it asks again. */
export async function ask<K extends Op>(op: K, input: Inputs[K], snapshot?: string, signal?: AbortSignal): Promise<Reply<K>> {
  for (let attempt = 0; ; attempt++) {
    const reply = await post<Reply<K>>("/rpc", { v: 1, op, input, snapshot }, signal);
    if (reply.reason !== "starting" && reply.reason !== "busy" || attempt >= 20) return reply;
    await new Promise(resolve => setTimeout(resolve, RETRY));
    signal?.throwIfAborted();
  }
}
