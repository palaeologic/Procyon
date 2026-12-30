/** Sends queries to a GraphQL API, and nothing else. No message here repeats what the API said. */
import { Unusable } from "../../server/releases.ts";

/** Milliseconds that one answer may take, and bytes that it may have. */
const PATIENCE = 60_000, LARGEST = 64 * 1024 * 1024;
/** How often to try again when the API is busy or the connection breaks. */
const RETRIES = 3;
export const SIGN_IN = "The API wants you to sign in. Put the header that it needs into a file and add --headers FILE. docs/graphql-import.md shows how";

export type Data = Record<string, unknown>;
/** `errors` says where in the data something is missing. */
export interface Answer { data: Data; errors: unknown[][] }
export type Variables = Record<string, { type: string; value: unknown }>;
export const isObject = (value: unknown): value is Data => typeof value === "object" && value !== null && !Array.isArray(value);

/** The API gave no answer to one query. Asking for less may help, unless it is a question of who asks. */
export class Refused extends Error {
  constructor(readonly why?: "sign-in" | "too much") { super("The API refused a query"); }
}

export class API {
  private hasAnswered = false;

  constructor(private readonly address: URL, private readonly headers: Record<string, string>) {
    const isHere = /^(localhost|127(\.\d+){3}|\[::1\])$/.test(address.hostname);
    if (address.protocol !== "https:" && !(address.protocol === "http:" && isHere)) throw new Unusable("The address of an API on another computer has to start with https://");
    if (address.username || address.password) throw new Unusable("Don't put a password into the address, where others on this computer can read it. Use --headers FILE");
  }

  async ask(selection: string, variables: Variables = {}, name = ""): Promise<Answer> {
    const given = Object.entries(variables);
    const declared = given.length ? `(${given.map(([name, { type }]) => `$${name}: ${type}`).join(", ")}) ` : "";
    const query = `query ${name && name + " "}${declared}{ ${selection} }`;
    // The only place where anything is sent.
    if (!isOneQuery(query)) throw new Error("Only a query may be sent");
    const { data, errors } = await this.send(JSON.stringify({ query, variables: Object.fromEntries(given.map(([name, { value }]) => [name, value])) }));
    const problems = Array.isArray(errors) ? errors as { message?: unknown; path?: unknown; extensions?: { code?: unknown } }[] : [];
    if (isObject(data) && !(problems.length && Object.values(data).every(value => value === null))) {
      return { data, errors: problems.map(({ path }) => Array.isArray(path) ? path as unknown[] : []) };
    }
    const isAboutRights = problems.some(({ message, extensions }) => /unauth|forbidden|permission|credentials|\b(log|sign)(ged|ed)? ?in\b/i.test(`${String(message)} ${String(extensions?.code)}`));
    throw new Refused(isAboutRights ? "sign-in" : undefined);
  }

  private async send(body: string): Promise<Data> {
    for (let attempt = 0; ; attempt++) {
      const answer = await this.post(body);
      if (answer === "broken" || [429, 502, 503, 504].includes(answer.status) && attempt < RETRIES) {
        if (attempt === RETRIES) throw new Unusable("The connection to the API broke off");
        const wait = answer === "broken" ? null : /^\d+$/.exec(answer.headers.get("retry-after") ?? "");
        await Bun.sleep(Math.min(Number(wait?.[0] ?? 2 ** attempt), 60) * 1000);
        continue;
      }
      this.hasAnswered = true;
      const { status, headers, text } = answer;
      if (status >= 300 && status < 400) {
        const next = URL.parse(headers.get("location") ?? "", this.address);
        throw new Unusable(`The API sends us on to ${next ? next.origin + next.pathname : "another address"}. If you trust that address, use it instead`);
      }
      if (status === 401 || status === 403) throw new Unusable(SIGN_IN);
      let reply: unknown;
      try { reply = JSON.parse(text); } catch { reply = undefined; }
      if (isObject(reply) && ("data" in reply || "errors" in reply)) return reply;
      if (status >= 500 || status === 429) throw new Refused();
      throw new Unusable(`This address doesn't answer like a GraphQL API (${status})`);
    }
  }

  private async post(body: string): Promise<{ status: number; headers: Headers; text: string } | "broken"> {
    try {
      const { status, headers, body: content } = await fetch(this.address, {
        method: "POST", body, redirect: "manual", signal: AbortSignal.timeout(PATIENCE),
        headers: { ...this.headers, accept: "application/json", "content-type": "application/json" },
      });
      const parts: Uint8Array[] = [];
      let size = 0;
      for await (const part of (content ?? []) as unknown as AsyncIterable<Uint8Array>) {
        parts.push(part);
        if ((size += part.length) > LARGEST) throw new Refused("too much");
      }
      return { status, headers, text: Buffer.concat(parts).toString("utf8") };
    } catch (error) {
      if (error instanceof Refused) throw error;
      if ((error as Error).name === "TimeoutError") throw new Refused("too much");
      if (this.hasAnswered) return "broken";
      const { code } = error as { code?: unknown };
      throw new Unusable(`The API can't be reached${typeof code === "string" ? ` (${code})` : ""}`);
    }
  }
}

/** Whether a document is one query and nothing else. Quotes and comments, which could hide something, aren't needed here. */
export function isOneQuery(document: string): boolean {
  if (!/^query [\w\s(){}[\]:,$!.]+$/.test(document)) return false;
  let depth = 0;
  for (let i = 0; i < document.length; i++) {
    if (document[i] === "{") depth++;
    if (document[i] === "}" && --depth <= 0) return depth === 0 && i === document.length - 1;
  }
  return false;
}
