import type { Graph } from "../contract/explorer";
import { nameOf, type Contents } from "./workspace";

/** Text a spreadsheet will show as it is. One that starts like a formula gets a quote in front, so it can't run. */
export function cell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? "'" + value : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll("\"", "\"\"")}"` : safe;
}

/** The links on the canvas, one per row, with enough beside each to trace it back. */
export function linksAsCsv({ facts }: Contents, graphs: Graph[], notice?: string): string {
  const rows = facts.map(({ subject, predicate, object, kind, graph }) => {
    const source = graphs.find(({ id }) => id === graph);
    return [subject.label, subject.id, subject.typeLabel, predicate.label, nameOf(object), "id" in object ? object.id : "", "typeLabel" in object ? object.typeLabel : "",
      kind, source?.origin ?? "", source?.live ? "live" : source?.version ?? "", source?.releasedAt ?? ""];
  });
  const head = ["From", "From ID", "From class", "Relationship", "To", "To ID", "To class", "Original or calculated", "Source", "Version", "Released"];
  return [head, ...rows, ...notice ? [[notice]] : []].map(row => row.map(cell).join(",")).join("\r\n") + "\r\n";
}

export function contentsAsJson({ items, facts, more }: Contents, graphs: Graph[], snapshot?: string, notice?: string): string {
  const complete = !more.length;
  return JSON.stringify({ v: 1, snapshot, complete, ...(complete ? {} : { note: "Some relationships had more links than were loaded." }), notice, graphs, items, facts }, null, 2) + "\n";
}

export function save(name: string, type: string, text: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text], { type }));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
}
