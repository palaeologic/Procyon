/** How Procyon says things. Plain words, and the same words everywhere. */
import type { Fact, Graph, Note, Status } from "../contract/explorer";
import { nameOf } from "./workspace";

export const number = (value: number) => value.toLocaleString("en-GB");
export const plural = (count: number, one: string, many = one + "s") => `${number(count)} ${count === 1 ? one : many}`;
export const day = (time: string) => new Date(time).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
export const moment = (time: string) =>
  new Date(time).toLocaleString("en-GB", { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" });
export const sentence = ({ subject, predicate, object }: Fact) => `${subject.label} → ${predicate.label} → ${nameOf(object)}`;
export const from = (graphs: Graph[], id: string) => {
  const graph = graphs.find(one => one.id === id);
  return graph ? `${graph.origin}, version ${graph.version}` : "Unknown source";
};
export const shorten = (text: string, length: number) => text.length > length ? text.slice(0, length - 1).trimEnd() + "…" : text;

/** What happened to an answer that isn't whole, and what to do about it. */
export function explain({ reason }: Pick<Status, "reason">, what: string): string {
  switch (reason) {
    case "page": return `Showing part of ${what}.`;
    case "bytes": return `${what[0].toUpperCase()}${what.slice(1)} are too large to show in one go. Continue to see the rest.`;
    case "timeout": return `Loading ${what} took too long and was stopped. Narrow it down and try again.`;
    case "budget": return `There is too much to look through for ${what}. Narrow it down and try again.`;
    case "cancelled": return "Stopped.";
    case "busy": return "Too many requests at once. Try again in a moment.";
    case "starting": return "Your data is still being prepared. Try again in a moment.";
    case "expired": return "Your data has been updated since you opened it.";
    case "invalid": return "That request isn't possible.";
    case "not-found": return "Nothing found.";
    default: return `Couldn't load ${what}.`;
  }
}

export const NOTES: Record<Note["reason"], string> = {
  missing: "Missing in the source", repeated: "Repeated in the source", uncertain: "Uncertain", limit: "Calculation limit",
  contradiction: "Contradiction", other: "Note",
};
