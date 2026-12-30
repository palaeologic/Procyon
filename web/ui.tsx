import type { ReactNode } from "react";
import type { Graph, Item, Kind, Status } from "../contract";

export const paths = {
  search: "M20 20l-5-5M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Z",
  graph: "M9 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0Zm12-7a3 3 0 1 1-6 0 3 3 0 1 1 6 0Zm0 14a3 3 0 1 1-6 0 3 3 0 1 1 6 0ZM8.5 10.5l7-4M8.5 13.5l7 4",
  table: "M3 4h18v16H3zM3 10h18M3 15h18M10 10v10",
  book: "M12 6C8 3 5 4 2 4v15c4-1 7-1 10 1 3-2 6-2 10-1V4c-4-1-7-1-10 2v14",
  catalog: "M3 6a9 3 0 1 1 18 0 9 3 0 1 1-18 0Zm0 0v12a9 3 0 0 0 18 0V6M3 12a9 3 0 0 0 18 0",
  back: "M20 12H4m7-7-7 7 7 7",
  next: "M4 12h16m-7-7 7 7-7 7",
  add: "M12 4v16M4 12h16",
  remove: "M4 12h16",
  fit: "M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6",
  close: "M5 5l14 14m0-14L5 19",
  undo: "M4 10h10a6 6 0 0 1 0 12h-2M9 5l-5 5 5 5",
  redo: "M20 10H10a6 6 0 0 0 0 12h2M15 5l5 5-5 5",
  path: "M7 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0Zm14 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0ZM7 6h9a3 3 0 1 1 0 6H8a3 3 0 0 0 0 6h9",
  moon: "M21 13A9 9 0 1 1 11 3a7 7 0 0 0 10 10Z",
  sun: "M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0ZM3 12H1m22 0h-2M12 1v2m0 18v2M4 4l2 2m12 12 2 2M4 20l2-2M18 6l2-2",
  exit: "M9 3H4v18h5m8-14 5 5-5 5m4-5H9",
  info: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM12 11v6m0-10v.5",
  tick: "M4 12l5 5L20 6",
  arrows: "M8 4 4 8l4 4M4 8h16m-4 4 4 4-4 4m4-4H4",
  menu: "M4 6h16M4 12h16M4 18h16",
  diamond: "M12 2 2 12l10 10 10-10Z",
  cube: "m12 2 9 5v10l-9 5-9-5V7Zm9 5-9 5-9-5m9 5v10",
  circle: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0Z",
  planes: "M12 2 2 8l10 6 10-6ZM2 13l10 6 10-6",
  bars: "M4 20V9M12 20V3M20 20v-6",
  panel: "M3 4h18v16H3ZM15 4v16",
  filter: "M4 7h3m5 0h8M4 17h8m5 0h3M12 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0Zm5 10a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0Z",
  keyboard: "M2 5h20v14H2ZM6 10h.2M10 10h.2M14 10h.2M18 10h.2M8 15h8",
  chevron: "M9 5l7 7-7 7",
  rule: "M5 3h14v18H5zM9 8h6m-6 4h6m-6 4h3",
};

export type Symbol = keyof typeof paths;
export function Icon({ name, size = 17 }: { name: Symbol; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={paths[name]} />
  </svg>;
}

export function Control({ icon, text, action, disabled, pressed, children }: {
  icon: Symbol; text: string; action: () => void; disabled?: boolean;
  pressed?: boolean; children?: ReactNode;
}) {
  return <button type="button" className="pc-control" aria-label={text} title={text}
    aria-pressed={pressed} onClick={action} disabled={disabled}><Icon name={icon} />{children}</button>;
}

export function Logo({ title }: { title?: string }) {
  return <div className="pc-logo">
    <svg viewBox="0 0 40 40" width="32" height="32" aria-hidden="true">
      <path d="M7 19 24 6l10 18-21 10Z" fill="none" stroke="currentColor" strokeWidth="2.5"/>
      <path d="M19 5Q19 19 5 20q14 1 14 15 1-14 15-15Q20 19 19 5Z" fill="currentColor"/>
      <circle cx="7" cy="19" r="4" fill="currentColor"/><circle cx="13" cy="34" r="4" fill="currentColor"/>
      <circle cx="34" cy="24" r="4" fill="currentColor"/><circle cx="24" cy="6" r="5" fill="#da8344"/>
    </svg>
    <strong>{title || "Procyon"}</strong>{!title && <span>Explorer</span>}
  </div>;
}

export function Badge({ kind }: { kind: Kind }) {
  return <span className={"pc-kind " + (kind === "Calculated" ? "calc" : "")}>{kind}</span>;
}

export function source(graphs: Graph[], id: string) {
  const graph = graphs.find(g => g.id === id);
  return graph ? `${graph.origin} · v${graph.version}` : "Source unavailable";
}

export function date(text: string) {
  return new Date(text).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export function ItemLine({ item, onClick, selected = false }: {
  item: Item; onClick: () => void; selected?: boolean;
}) {
  return <button className="pc-result" onClick={onClick} aria-current={selected || undefined}>
    <span className={"pc-marker " + item.category}>
      <Icon name={item.category === "entity" ? "cube" : item.category === "rule" ? "rule"
        : item.category === "class" ? "planes" : "arrows"}/>
    </span>
    <span><strong>{item.label}</strong><small>{item.category === "entity" ? item.typeLabel : item.category}</small></span>
    <Icon name="chevron" size={14} />
  </button>;
}

export function whyIncomplete(status: Status, noun: string) {
  switch (status.reason) {
    case "timeout": return `Timed out while loading ${noun}. Try a smaller request.`;
    case "budget": return `Search stopped at the work limit. Results for ${noun} are incomplete.`;
    case "page": return `Only part of ${noun} is shown.`;
    case "bytes": return `The size limit stopped loading ${noun}. Some results are missing.`;
    case "cancelled": return `Stopped loading ${noun}.`;
    case "busy": return "Two requests are already running. Try again shortly.";
    case "expired": return "Your view has expired. Reload to see the current release.";
    case "not-found": return "No match found.";
    case "invalid": return "This request isn't supported. Check your selection.";
    default: return `Could not load ${noun}. Try again.`;
  }
}
