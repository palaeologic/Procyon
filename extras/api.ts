import type { Inputs, Op, Reply } from "../contract";

let active = 0;
const waiting: (() => void)[] = [];
// Leave room for periodic session checks, and avoid bursts on replays.
export async function post<T>(path: string, value: unknown, signal?: AbortSignal): Promise<T> {
  if (active >= 2) await new Promise<void>(resolve => waiting.push(resolve));
  active++;
  try {
    const response = await fetch(path, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(value), signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(9000)]) : AbortSignal.timeout(9000) });
    if (response.status === 401 && path !== "/login") window.dispatchEvent(new Event("signedout"));
    if (!response.ok) throw Error(response.status === 404 ? "Not found" : "Request unavailable");
    return response.status === 204 ? undefined as T : await response.json();
  } finally { active--; waiting.shift()?.(); }
}

export function rpc<K extends Op>(op: K, input: Inputs[K], snapshot?: string, signal?: AbortSignal) {
  return post<Reply<K>>("/rpc", { v: 1, op, input, snapshot }, signal);
}
