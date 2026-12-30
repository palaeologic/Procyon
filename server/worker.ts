import { prepare, execute, type Scope } from "../engine/index.ts";
import { compare } from "../engine/diff.ts";
import { project } from "./views.ts";
import type { Job, Init } from "./pool.ts";

const channel = self as unknown as {
  onmessage: (event: MessageEvent<Job | Init>) => void;
  postMessage: (data: unknown) => void;
};
let current: Scope, prior: Scope | undefined;
channel.onmessage = ({ data }) => {
  try {
    if (data.kind === "init") {
      const { graphs, prohibited, secret } = data;
      current = prepare(data.current, graphs, prohibited, secret);
      prior = data.previous && prepare(data.previous, graphs, prohibited, secret);
      return;
    }
    const result = data.kind === "view" ? project(current, data.view, data.saving)
      : data.kind === "changes" ? prior && compare(current, prior, data.id)
      : execute(current, data.body);
    channel.postMessage({ result });
  } catch {
    channel.postMessage({ error: true });
  }
};
