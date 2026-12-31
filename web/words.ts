/** How Procyon says things. Plain words, and the same words everywhere. */
import { UNCOUNTED, type Fact, type Graph, type Note, type Status } from "../contract/explorer";
import { nameOf } from "./workspace";

export const number = (value: number) => value === UNCOUNTED ? "uncounted" : value.toLocaleString("en-GB");
export const plural = (count: number, one: string, many = one + "s") => `${number(count)} ${count === 1 ? one : many}`;
export const day = (time: string) => new Date(time).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
export const moment = (time: string) =>
  new Date(time).toLocaleString("en-GB", { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" });
/** The time for something of today, else the day. The whole story is one click away. */
export const lately = (time: string) => new Date(time).toDateString() === new Date().toDateString()
  ? `today at ${new Date(time).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}` : day(time);
export const sentence = ({ subject, predicate, object }: Fact) => `${subject.label} → ${predicate.label} → ${nameOf(object)}`;
/** The version of conclusions is made from the versions of all they rest on. "Why?" lists those, so it isn't here. */
export const from = (graphs: Graph[], id: string) => {
  const graph = graphs.find(one => one.id === id);
  return !graph ? "Unknown source" : graph.live ? `${graph.origin}, live` : graph.role === "conclusions" ? graph.origin : `${graph.origin}, version ${graph.version}`;
};
/** Which live sources are missing from an answer, or nothing when all of them are in it. */
export const absent = (graphs: Graph[]) => {
  const names = graphs.filter(graph => graph.missing).map(graph => graph.origin);
  return names.length ? `${names.join(" and ")} didn't answer, so what ${names.length > 1 ? "they hold" : "it holds"} is missing here.` : "";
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
    case "expired": return "There is newer data. Update to see this.";
    case "invalid": return "That request isn't possible.";
    case "not-found": return "Nothing found.";
    case "unsupported": return "That can't be asked of a live source. A released snapshot of the same data can answer it.";
    default: return `Couldn't load ${what}.`;
  }
}

/** What a menu of classes calls those that don't belong to one source. */
export const ELSEWHERE = { several: "In several sources", others: "Broader or calculated" };

export const NOTES: Record<Note["reason"], string> = {
  missing: "Missing in the source", repeated: "Repeated in the source", uncertain: "Uncertain", limit: "Calculation limit",
  contradiction: "Contradiction", other: "Note",
};
