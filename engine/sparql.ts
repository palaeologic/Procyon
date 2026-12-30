/**
 * Answers SPARQL over the released RDF of exactly the graphs it is given. Nothing else is in its
 * memory. It only ever reads, and the WebAssembly it runs on has no way to open a connection.
 */
import { createHash } from "node:crypto";
import { closeSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { defaultGraph, initSync, namedNode, Store, type DefaultGraph, type NamedNode } from "oxigraph/web.js";
import type { GraphEntry, Policy } from "../contract/release.ts";
import { UnusableRelease } from "./load.ts";

/** The built server has the file beside it. */
const WASM = new URL(import.meta.url.endsWith(".ts") ? "../node_modules/oxigraph/web_bg.wasm" : "./oxigraph.wasm", import.meta.url);
const PAGE = 65_536;
const PIECE = 1 << 20;
const LABEL = "http://www.w3.org/2000/01/rdf-schema#label";

export type RdfGraph = Pick<GraphEntry, "id" | "iri" | "role" | "rdf">;
export interface Question {
  query: string;
  /** What the client can read, as its `Accept` header says it. */
  accept: string;
  /** The graphs that the protocol, instead of the query, asks for. */
  from: string[];
  named: string[];
}
/** A whole result, or one sentence for whoever wrote the query. A result is never cut. */
export type Answer = { type: string; body: string } | Problem;
export interface Problem { problem: string; line?: number; column?: number; status?: number }

/** Largest result. More than that is refused, with a sentence that says what to do. */
export const MOST = { rows: 100_000, bytes: 32 * 1024 * 1024 };

export class SparqlEngine {
  private readonly memory: WebAssembly.Memory;
  private readonly store: Store;
  /** Graphs that make every statement exactly once. Left out if the released ones do. */
  private readonly once?: (DefaultGraph | NamedNode)[];

  constructor(graphs: RdfGraph[], file: (sha256: string) => string, policy: Policy) {
    this.memory = initSync({ module: readFileSync(WASM) }).memory;
    this.store = new Store();
    const load = (graph: RdfGraph, use: Use) => {
      // An error doesn't come back out of WebAssembly as it went in, so the reason is kept here.
      let reason: string | undefined;
      const refuse = (why: string): never => { throw new Error(reason = why); };
      try {
        this.store.load(pieces(file(graph.rdf), graph, use, refuse), { format: "application/n-quads" });
      } catch (error) {
        throw new UnusableRelease(`${graph.id}: its RDF ${reason ?? (error instanceof WebAssembly.RuntimeError ? "is too large for SPARQL" : "can't be read")}`);
      }
    };
    const screen = contentGuard(policy);
    for (const graph of graphs) load(graph, screen);
    // Records never repeat their definitions, and conclusions never repeat their records.
    if (new Set(graphs.map(graph => graph.role)).size === graphs.length) return;
    // Oxigraph gives a statement once for each graph that makes it, also when it is asked about all
    // graphs as one, and counts would be wrong. So the default graph gets what all but the largest
    // say, where each statement is there once, and then loses what the largest says as well.
    const size = ({ rdf }: RdfGraph) => statSync(file(rdf)).size;
    const largest = graphs.reduce((one, other) => size(other) > size(one) ? other : one);
    for (const graph of graphs) if (graph !== largest) load(graph, withoutName);
    this.store.update(`DELETE { ?s ?p ?o } WHERE { ?s ?p ?o . GRAPH <${largest.iri}> { ?s ?p ?o } }`);
    this.once = [defaultGraph(), namedNode(largest.iri)];
  }

  /**
   * Leaves one query as much memory again as the data takes, and at least this much. WebAssembly
   * can use 4 GB and has no smaller limit, so the rest is taken away without ever being touched.
   */
  limitMemory(least = 256 * 1024 * 1024) {
    const used = this.memory.buffer.byteLength;
    this.memory.grow(Math.max(Math.floor((65_536 * PAGE - used - Math.max(used, least)) / PAGE), 0));
  }

  /** When it runs out of memory it throws, and can't be used any more. */
  ask({ query, accept, from, named }: Question): Answer {
    const { form, words, depth } = outline(query);
    if (UPDATES.has(form)) return { problem: "Procyon is for reading. Change the data where it lives." };
    if (words.some(({ word }) => word === "SERVICE")) return { problem: "SERVICE would ask another computer, which Procyon never does. Leave that part out." };
    const sources = words.filter(({ word }, i) => word === "FROM" && words[i + 1]?.word !== "NAMED").length;
    if (sources > 1 || from.length > 1) return { problem: "FROM can name one graph. Leave it out to ask all graphs together, or use GRAPH to ask several." };

    const table = form !== "CONSTRUCT" && form !== "DESCRIBE";
    const type = choose(accept, table ? TABLES : GRAPHS);
    if (!type) return { status: 406, problem: `This query can be answered as ${(table ? TABLES : GRAPHS).join(", ")}. Name one of them in the Accept header.` };

    const top = words.filter(word => word.depth === 0);
    let text = query;
    if (form === "SELECT" && depth === 0 && !top.some(({ word }) => word === "LIMIT")) {
      const end = top.findLast(({ word }) => word === "VALUES")?.at ?? query.length;
      text = `${query.slice(0, end)}\nLIMIT ${MOST.rows + 1}\n${query.slice(end)}`;
    }
    const graphs = from.length || named.length ? { default_graph: from.map(iri => namedNode(iri)), named_graphs: named.map(iri => namedNode(iri)) }
      : words.some(({ word }) => word === "FROM") ? {} : this.once ? { default_graph: this.once } : { use_default_graph_as_union: true };
    let body: string;
    try {
      body = this.store.query(text, { results_format: type, ...graphs }) as string;
    } catch (error) {
      if (!(error instanceof Error) || error.name !== "Error") throw error;
      return explain(error.message, query);
    }
    if (body.length > MOST.bytes) return { status: 422, problem: `The result is larger than ${MOST.bytes / 1024 / 1024} MB. Ask for less at a time, for example with LIMIT.` };
    if (form === "SELECT" && ROWS[type](body) > MOST.rows) {
      return { status: 422, problem: `The result has more than ${MOST.rows.toLocaleString("en-GB")} rows. Add LIMIT to get the first ones, or narrow the question down.` };
    }
    return { type, body };
  }

  /** Those of these addresses that something here is named by. A hidden one and an invented one are both left out. */
  known(iris: string[]): string[] {
    return iris.filter(iri => {
      try { return this.store.match(namedNode(iri), namedNode(LABEL)).length > 0; } catch { return false; }
    });
  }
}

// Reading the files

type Refuse = (why: string) => never;
/** Gets whole lines, and can give back others to load in their place. */
type Use = (lines: string, graph: RdfGraph, refuse: Refuse) => string | void;

/** A file piece by piece, because RDF with its proofs is large. Nothing is kept of one that doesn't match its digest. */
function* pieces(path: string, graph: RdfGraph, use: Use, refuse: Refuse) {
  const hash = createHash("sha256"), decoder = new TextDecoder("utf-8", { fatal: true });
  const buffer = Buffer.allocUnsafe(PIECE);
  const file = openSync(path, "r");
  let rest = "";
  try {
    for (let size; (size = readSync(file, buffer)) > 0;) {
      const piece = buffer.subarray(0, size);
      hash.update(piece);
      const text = rest + decoder.decode(piece, { stream: true });
      const end = text.lastIndexOf("\n") + 1;
      rest = text.slice(end);
      yield use(text.slice(0, end), graph, refuse) ?? piece;
    }
  } finally {
    closeSync(file);
  }
  if (rest || hash.digest("hex") !== graph.rdf) refuse("doesn't match its digest");
}

/** Puts statements into the default graph. The first time they were read, each line was seen to end like this. */
const withoutName: Use = (lines, { iri }) => lines.replaceAll(` <${iri}> .\n`, " .\n");

/** Every text, and every name that Procyon didn't make itself. */
const TERMS = /"((?:[^"\\]|\\.)*)"|<(?!urn:procyon:)([^>]*)>/g;

/** The check that an index makes of its own files (engine/load.ts), on RDF. Readers see names here too, so it covers those. */
function contentGuard({ prohibited }: Policy): Use {
  const predicates = new Set(prohibited.predicates);
  const patterns = prohibited.patterns.map(pattern => new RegExp(pattern, "u"));
  return (lines, { iri }, refuse) => {
    if (lines.split(` <${iri}> .\n`).length !== lines.split("\n").length) refuse("holds statements of another graph");
    for (const [, text, name] of lines.matchAll(TERMS)) {
      if (predicates.has(name)) refuse("uses a prohibited predicate");
      const said: string = name ?? (text.includes("\\") ? JSON.parse(`"${text}"`) : text);
      if (patterns.some(pattern => pattern.test(said))) refuse("contains prohibited text");
    }
  };
}

// Reading the query

const UPDATES = new Set(["INSERT", "DELETE", "WITH", "LOAD", "CLEAR", "CREATE", "DROP", "COPY", "MOVE", "ADD"]);
/** Addresses, texts, comments, variables and languages, then short names, words and brackets. */
const TOKENS = new RegExp([
  /<[^<>"{}|^`\\\s]*>/, /"""(?:[^"\\]|\\[^]|"(?!""))*"""/, /'''(?:[^'\\]|\\[^]|'(?!''))*'''/, /"(?:[^"\\\n\r]|\\.)*"/, /'(?:[^'\\\n\r]|\\.)*'/,
  /#[^\n\r]*/, /[?$@][\w\u0080-\uffff]*/, /(?:[\w\u0080-\uffff][\w.\u0080-\uffff-]*)?:(?:[\w.:%\u0080-\uffff-]|\\.)*/, /[\w\u0080-\uffff][\w.\u0080-\uffff-]*/, /[(){}]/,
].map(one => one.source).join("|"), "g");

/**
 * The words a query is built from, without its names and texts, and how deep in brackets each is.
 * It only serves to explain what Procyon doesn't do. The engine couldn't do it either.
 */
function outline(query: string) {
  const words: { word: string; at: number; depth: number }[] = [];
  let depth = 0;
  for (const { 0: token, index } of query.matchAll(TOKENS)) {
    if (token === "(" || token === "{") depth++;
    else if (token === ")" || token === "}") depth--;
    else if (/^\w/.test(token) && !token.includes(":")) {
      for (const { 0: word, index: inside } of token.matchAll(/[a-z_]+/gi)) words.push({ word: word.toUpperCase(), at: index + inside, depth });
    }
  }
  return { form: words.find(({ word }) => !["BASE", "PREFIX", "VERSION"].includes(word))?.word ?? "", words, depth };
}

/** Turns the parser's message into a place and a sentence. It only ever speaks about the query, never about data. */
function explain(message: string, query: string): Problem {
  const [, row, position, rest] = /^error at (\d+):(\d+): expected (?:one of )?([^]*)$/.exec(message) ?? [];
  if (!row) return { problem: /^The (custom function|blank node) /.test(message) ? message + "." : "This query can't be answered." };
  const expected = rest.replace(/\[[^]*?\](?=, |$)|"(?:[^"\\]|\\.)*"/g, "").split(", ").filter(Boolean);
  const reason = expected.find(one => one.includes(" "));
  // A word is only compared once it is read, so the parser stops as far behind the mistake as the word is long.
  const shift = rest.includes("[") || rest.includes("\"") ? 0 : Math.max(...expected.map(word => word.length));
  const before = query.split("\n").slice(0, Number(row) - 1).reduce((sum, line) => sum + line.length + 1, 0) + Number(position) - 1;
  const tokens = [...query.matchAll(TOKENS)];
  const at = before - shift;
  if (!reason && at >= query.trimEnd().length) return { problem: "The query ends too early. A bracket or a quotation mark may be missing." };
  const token = reason ? tokens.findLast(({ index }) => index < before)
    : tokens.find(({ 0: text, index }) => index + text.length > at || index + text.length === at && /\w$/.test(text));
  if (!token) return { problem: "This query can't be understood." };
  const lines = query.slice(0, token.index).split("\n");
  const [line, column] = [lines.length, lines.at(-1)!.length + 1], said = token[0].slice(0, 40);
  if (reason === undefined) return { problem: `The query can't be understood from ${said} on.`, line, column };
  if (reason === "Prefix not found") return { problem: `The prefix of ${said} isn't declared. Add a PREFIX line for it at the top.`, line, column };
  if (reason === "IRI parsing failed") return { problem: `${said} isn't a complete address, such as <https://example.org/a>.`, line, column };
  // These are only noticed when the whole query has been read, so the place would mislead.
  return { problem: reason.startsWith("The SELECT contains") ? "SELECT names a variable that is missing from GROUP BY, or that nothing in the query sets." : reason + "." };
}

// Ways to write a result

const TABLES = ["application/sparql-results+json", "text/csv", "text/tab-separated-values", "application/sparql-results+xml"];
const GRAPHS = ["text/turtle", "application/n-triples"];
const ALSO: Record<string, string> = { "application/json": TABLES[0], "application/xml": TABLES[3], "text/xml": TABLES[3], "text/plain": GRAPHS[1] };

const ROWS: Record<string, (body: string) => number> = {
  [TABLES[0]]: body => JSON.parse(body).results.bindings.length,
  [TABLES[1]]: body => (body.match(/"(?:[^"]|"")*"|\n/g) ?? []).filter(one => one === "\n").length - 1,
  [TABLES[2]]: body => body.split("\n").length - 2,
  [TABLES[3]]: body => body.split("<result>").length - 1,
};

/** The first of the offered types that a client likes best, or undefined when it can read none of them. */
function choose(accept: string, offered: string[]): string | undefined {
  const wanted = (accept || "*/*").split(",").map(part => {
    const [name, ...rest] = part.trim().toLowerCase().split(";").map(one => one.trim());
    return { name: ALSO[name] ?? name, weight: Number(rest.find(one => one.startsWith("q="))?.slice(2) ?? 1) };
  });
  const liking = (type: string) => Math.max(0, ...wanted.filter(({ name }) =>
    name === type || name === "*/*" || name.endsWith("/*") && type.startsWith(name.slice(0, -1))).map(({ weight }) => weight));
  const [best] = offered.map(type => ({ type, likes: liking(type) })).sort((a, b) => b.likes - a.likes);
  return best.likes > 0 ? best.type : undefined;
}
