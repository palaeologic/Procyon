/**
 * Answers SPARQL for one exact set of graphs, in a process of its own. A query can go on for ever and
 * WebAssembly can't be interrupted, not even in a worker, so the server ends the process instead.
 */
import type { Policy } from "../contract/release.ts";
import { UnusableRelease } from "../engine/load.ts";
import { SparqlEngine, type Answer, type Question, type RdfGraph } from "../engine/sparql.ts";
import { whereabouts } from "./log.ts";

/** First the graphs, with the path of each file by its digest. Then one question at a time. */
export type ToProcess = { graphs: RdfGraph[]; files: Record<string, string>; policy: Policy } | { question: Question } | { iris: string[] };
export type FromProcess = { ready: true } | { failed: string } | { answer: Answer } | { known: string[] } | { broken: true };

let engine: SparqlEngine;

function perform(message: ToProcess): FromProcess {
  if ("graphs" in message) {
    try {
      engine = new SparqlEngine(message.graphs, digest => message.files[digest], message.policy);
      engine.limitMemory();
      Bun.gc(true);
      return { ready: true };
    } catch (error) {
      return { failed: error instanceof UnusableRelease ? error.message : whereabouts(error) };
    }
  }
  try {
    return "question" in message ? { answer: engine.ask(message.question) } : { known: engine.known(message.iris) };
  } catch {
    // Out of memory, or nested too deeply. Nothing in this process can be relied on after that.
    return { broken: true };
  }
}

process.on("message", (message: ToProcess) => process.send!(perform(message)));
process.on("disconnect", () => process.exit());
// Ctrl+C reaches every process in a terminal. The server decides what it means, and ends this one in time.
process.on("SIGINT", () => {});

// If someone kills the server while a query is running, only another thread can still notice.
const watch = `setInterval(() => { if (process.ppid !== ${process.ppid}) process.kill(process.pid, "SIGKILL"); }, 1000);`;
new Worker(URL.createObjectURL(new Blob([watch])));
