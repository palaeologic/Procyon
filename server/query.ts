/** What questions in SPARQL and GraphQL look like over HTTP. The app asks them, and so do programs that have a token. */
import { createHash } from "node:crypto";
import { identifier, record } from "../contract/check.ts";
import type { Reason } from "../contract/explorer.ts";
import type { GraphqlRequest } from "../engine/graphql.ts";
import { snapshotOf } from "../engine/scope.ts";
import type { Question } from "../engine/sparql.ts";
import { body, json, MOST_BYTES } from "./http.ts";
import { Refused, type Answers, type Plan } from "./pool.ts";
import type { Live } from "./releases.ts";
import type { SparqlPool } from "./sparql.ts";

const READING = "Procyon is for reading. Change the data where it lives.";
const GRAPHQL = "application/graphql-response+json";
/** How often a question may wait again for an index that is still loading. Each time takes as long as one answer may. */
const PATIENCE = 5;

export type Language = "/sparql" | "/graphql";
export const isLanguage = (path: string): path is Language => path === "/sparql" || path === "/graphql";

/** The token that a program sent, or undefined when it didn't mean to send one. */
export const bearer = (request: Request) => /^Bearer\b *(.*)$/i.exec(request.headers.get("authorization") ?? "")?.[1];

/** A question that can't be answered, with a sentence for whoever asked. `again` says after how many seconds it could help to ask again. */
class Unanswered extends Error {
  constructor(readonly status: number, message: string, readonly again?: number, readonly place: { line?: number; column?: number } = {}) {
    super(message);
  }
}
const REFUSED: Partial<Record<Reason, [status: number, message: string, again?: number]>> = {
  timeout: [422, "This query took too long and was stopped. Narrow it down, or ask for less at a time."],
  budget: [422, "This query needed too much memory and was stopped. Narrow it down, or ask for less at a time."],
  busy: [503, "Too many queries are running. Wait a moment and ask again.", 2],
  starting: [503, "Your data is still being prepared for queries. Wait a moment and ask again.", 3],
};

/** Says why there is no answer, in the form that tools for each language expect. An unexpected error is thrown again. */
export function explain(language: Language, error: unknown): Response {
  if (error instanceof Refused) error = new Unanswered(...REFUSED[error.reason] ?? [503, "This can't be answered right now. Try again later.", 30]);
  if (!(error instanceof Unanswered)) throw error;
  const { status, message, again, place } = error;
  return json(language === "/graphql" ? { errors: [{ message }] } : { error: message, ...place }, status, {
    ...again ? { "retry-after": String(again) } : {}, ...status === 401 ? { "www-authenticate": "Bearer" } : {}, ...status === 405 ? { allow: "POST" } : {},
  });
}
/** One answer for a token that was invented, has ended, or belongs to someone who may not ask any more. */
export const ended = (language: Language) =>
  explain(language, new Unanswered(401, "This token doesn't work. It may have ended, or your access has changed. Create a new one in Procyon."));

/** Answers one question from the graphs in the plan, and from nothing else. */
export async function ask(language: Language, request: Request, plan: Plan, pool: Answers, sparql: SparqlPool): Promise<Response> {
  if (request.method !== "POST" || new URL(request.url).search) {
    throw new Unanswered(405, "Send the question in the body of a POST request. An address ends up in logs and in the history of a browser.");
  }
  if (language === "/sparql") {
    const answer = await sparql.ask(plan, await readSparql(request), request.signal);
    if ("problem" in answer) throw new Unanswered(answer.status ?? 400, answer.problem, undefined, { line: answer.line, column: answer.column });
    const type = answer.type.startsWith("text/") ? answer.type + "; charset=utf-8" : answer.type;
    return body(answer.body, 200, { "content-type": type, "procyon-snapshot": snapshotOf(plan.graphs) });
  }
  const question = await readGraphql(request);
  for (let left = PATIENCE; ; left--) {
    try {
      const answer = await pool.run(plan, { kind: "graphql", question }, request.signal);
      if (!request.headers.get("accept")?.includes(GRAPHQL)) return body(answer);
      return body(answer, answer.startsWith('{"errors"') ? 400 : 200, { "content-type": GRAPHQL });
    } catch (error) {
      if (!(error instanceof Refused) || error.reason !== "starting" || !left) throw error;
    }
  }
}

/** As https://www.w3.org/TR/sparql11-protocol/ has it, except that nothing may be in the address. */
async function readSparql(request: Request): Promise<Question> {
  const type = mediaType(request), accept = request.headers.get("accept") ?? "";
  if (type === "application/sparql-query") return { query: await read(request), accept, from: [], named: [] };
  if (type === "application/sparql-update") throw new Unanswered(400, READING);
  if (type !== "application/x-www-form-urlencoded") throw new Unanswered(415, "Send the query as application/sparql-query, or as a form with a field called `query`.");
  const form = new URLSearchParams(await read(request)), [query, ...more] = form.getAll("query");
  if (form.has("update")) throw new Unanswered(400, READING);
  if (query === undefined || more.length) throw new Unanswered(400, "The form needs one field called `query`.");
  return { query, accept, from: form.getAll("default-graph-uri"), named: form.getAll("named-graph-uri") };
}

/** As https://graphql.github.io/graphql-over-http/ has it. Fields it doesn't know are ignored there. */
async function readGraphql(request: Request): Promise<GraphqlRequest> {
  if (mediaType(request) !== "application/json") throw new Unanswered(415, "Send the question as application/json, with a field called `query`.");
  const text = await read(request), empty = (value: unknown) => value === undefined || value === null;
  let value: unknown;
  try { value = JSON.parse(text); } catch { /* Said below. */ }
  if (record(value) && typeof value.query === "string" && (empty(value.variables) || record(value.variables)) && (empty(value.operationName) || typeof value.operationName === "string")) {
    return { query: value.query, variables: value.variables, operationName: value.operationName } as GraphqlRequest;
  }
  throw new Unanswered(400, "Send a JSON object with `query`, and if you need them `variables` and `operationName`.");
}

const mediaType = (request: Request) => request.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
async function read(request: Request): Promise<string> {
  const data = await request.arrayBuffer();
  if (data.byteLength > MOST_BYTES) throw new Unanswered(413, `A question can be up to ${MOST_BYTES / 1024} KB long.`);
  try { return new TextDecoder("utf-8", { fatal: true }).decode(data); } catch { throw new Unanswered(400, "The question isn't valid UTF-8."); }
}

const STANDARD: Record<string, string> = {
  "http://www.w3.org/1999/02/22-rdf-syntax-ns#": "rdf_", "http://www.w3.org/2000/01/rdf-schema#": "rdfs_", "http://www.w3.org/2002/07/owl#": "owl_",
  "http://www.w3.org/2004/02/skos/core#": "skos_", "https://w3id.org/procyon/vocab#": "procyon_", "https://w3id.org/procyon/vocab#rule_": "rule_",
};
/** Identifiers that Release may have given an address, the likeliest first (docs/release.md, Identifiers). */
export function identifiers(iri: string, namespaces: Live["namespaces"]): string[] {
  const shorten = (prefixes: Record<string, string>) => {
    const [longest] = Object.keys(prefixes).filter(namespace => iri.startsWith(namespace)).sort((a, b) => b.length - a.length);
    return longest === undefined ? "" : prefixes[longest] + iri.slice(longest.length);
  };
  const own = shorten(namespaces);
  return [shorten(STANDARD), identifier(own) ? own : "x" + createHash("sha256").update(iri).digest("base64url").slice(0, 22)].filter(identifier);
}

/** What the app calls the records and terms at these addresses. One that is hidden and one that is invented are both left out. */
export async function items(iris: string[], plan: Plan, namespaces: Live["namespaces"], pool: Answers, sparql: SparqlPool, signal: AbortSignal): Promise<string> {
  // Namespaces serve every graph. If other addresses got this far, a prefix could tell that something hidden has one.
  const known = await sparql.known(plan, iris, signal);
  return pool.run(plan, { kind: "items", ids: Object.fromEntries(known.map(iri => [iri, identifiers(iri, namespaces)])) }, signal);
}
