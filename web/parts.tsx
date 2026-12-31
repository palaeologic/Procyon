/** Small pieces that every screen uses. */
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { Graph, Item, Kind, Op } from "../contract/explorer";
import type { Pages } from "./pages";
import { absent, explain, from, number } from "./words";

/** Line icons drawn for Procyon, on a 24 by 24 grid. */
export const ICONS = {
  search: "M20 20l-4.5-4.5M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z",
  explore: "M9 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Zm12-7a3 3 0 1 1-6 0 3 3 0 0 1 6 0Zm0 14a3 3 0 1 1-6 0 3 3 0 0 1 6 0ZM8.6 10.5l6.8-4M8.6 13.5l6.8 4",
  ask: "M4 5h16v11H10l-5 4v-4H4ZM9.5 8.8a2.5 2 0 1 1 3.4 1.9c-.6.3-.9.6-.9 1.3M12 13.6v.1",
  code: "M8.5 7 3.5 12l5 5M15.5 7l5 5-5 5M13.5 4.5l-3 15",
  book: "M12 6C8 3.5 5 4 2.5 4.3v14.5C6 18 9 18 12 20c3-2 6-2 9.5-1.2V4.3C19 4 16 3.5 12 6Zm0 0v14",
  saved: "M6 3h12v18l-6-4.5L6 21Z",
  data: "M3.5 6a8.5 3 0 1 0 17 0 8.5 3 0 1 0-17 0Zm0 0v12a8.5 3 0 0 0 17 0V6M3.5 12a8.5 3 0 0 0 17 0",
  table: "M3 5h18v14H3ZM3 10h18M3 14.5h18M9.5 10v9",
  path: "M7 6a2 2 0 1 1-4 0 2 2 0 0 1 4 0Zm14 12a2 2 0 1 1-4 0 2 2 0 0 1 4 0ZM7 6h9a3 3 0 0 1 0 6H8a3 3 0 0 0 0 6h9",
  undo: "M4 9h10.5a5.5 5.5 0 0 1 0 11H11M8.5 4.5 4 9l4.5 4.5", redo: "M20 9H9.5a5.5 5.5 0 0 0 0 11H13M15.5 4.5 20 9l-4.5 4.5",
  add: "M12 5v14M5 12h14", remove: "M5 12h14", close: "M6 6l12 12M18 6 6 18", tick: "M5 12.5 10 17.5 19.5 7",
  fit: "M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5", left: "M14.5 5.5 8 12l6.5 6.5", right: "M9.5 5.5 16 12l-6.5 6.5", back: "M19 12H5M11 6l-6 6 6 6", out: "M5 12h14M13 6l6 6-6 6", up: "M12 19V5M6 11l6-6 6 6", down: "M12 5v14M6 13l6 6 6-6",
  sun: "M16.5 12a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0ZM12 2.5v2M12 19.5v2M4.5 4.5l1.4 1.4M18.1 18.1l1.4 1.4M2.5 12h2M19.5 12h2M4.5 19.5l1.4-1.4M18.1 5.9l1.4-1.4",
  moon: "M20.5 13.5A8.5 8.5 0 1 1 10.5 3.5a7 7 0 0 0 10 10Z", leave: "M10 4H5v16h5M15 8l4 4-4 4M19 12H9.5",
  info: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 11v5.5M12 7.5v.1", warning: "M12 4 2.8 19.5h18.4ZM12 10v4.5M12 17v.1",
  eye: "M3 12c2.5-4 5.5-6 9-6s6.5 2 9 6c-2.5 4-5.5 6-9 6s-6.5-2-9-6ZM14.6 12a2.6 2.6 0 1 1-5.2 0 2.6 2.6 0 0 1 5.2 0Z", home: "M4 11.5 12 4.5l8 7M6.5 9.5v10h11v-10", panel: "M3.5 5h17v14h-17ZM9.5 5v14", unfolded: "M6 9.5l6 6 6-6",
  hide: "M3 12c2.5-4 5.5-6 9-6s6.5 2 9 6c-2.5 4-5.5 6-9 6s-6.5-2-9-6ZM4 20 20 4", keyboard: "M2.5 6h19v12h-19ZM6.5 10h.1M10 10h.1M14 10h.1M17.5 10h.1M8 14h8",
  save: "M12 4v11M7 10.5l5 5 5-5M4.5 20h15", history: "M4 12a8 8 0 1 0 2.5-5.8L4 8.5M4 4v4.5h4.5M12 8v4.5l3 2", link: "M10 14a4 4 0 0 0 5.7 0l3-3A4 4 0 0 0 13 5.3l-1.5 1.5M14 10a4 4 0 0 0-5.7 0l-3 3A4 4 0 0 0 11 18.7l1.5-1.5",
  bin: "M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13M10.5 11v5.5M13.5 11v5.5", rule: "M5.5 3.5h13v17h-13ZM9 8.5h6M9 12h6M9 15.5h3", class: "M12 3.5 3 8l9 4.5L21 8ZM3 12.5 12 17l9-4.5", filter: "M4 7h9M17 7h3M4 17h3M11 17h9M17 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0ZM11 17a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z",
  run: "M7.5 5v14L19 12Z", edit: "M4.5 19.5l1-4.2L16 4.8l3.2 3.2L8.7 18.5ZM13.8 7l3.2 3.2",
  diamond: "M12 3 3 12l9 9 9-9Z", cube: "M12 3l8 4.5v9L12 21l-8-4.5v-9ZM20 7.5 12 12 4 7.5M12 12v9", ring: "M20 12a8 8 0 1 1-16 0 8 8 0 0 1 16 0ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z",
  bars: "M5 20V10M12 20V4M19 20v-7", map: "M12 21c-4.4-4.6-6.5-8-6.5-11a6.5 6.5 0 0 1 13 0c0 3-2.1 6.4-6.5 11ZM14.4 10a2.4 2.4 0 1 1-4.8 0 2.4 2.4 0 0 1 4.8 0Z", drop: "M12 3.5c4 5 6 7.7 6 10.5a6 6 0 0 1-12 0c0-2.8 2-5.5 6-10.5Z", hexagon: "M12 3l7.8 4.5v9L12 21l-7.8-4.5v-9Z", star: "M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.9L12 16.9l-5.2 2.8 1-5.9L3.5 9.7l5.9-.8Z", dot: "M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z",
} as const;
export type IconName = keyof typeof ICONS;

export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return <svg className="icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={ICONS[name]}/></svg>;
}

export function Button({ icon, label, onClick, kind = "plain", hideLabel = false, disabled, pressed, title, children }: {
  icon?: IconName; label: string; onClick: () => void; kind?: "plain" | "main" | "quiet" | "text"; hideLabel?: boolean;
  disabled?: boolean; pressed?: boolean; title?: string; children?: ReactNode;
}) {
  return <button type="button" className={`button ${kind}`} onClick={onClick} disabled={disabled} aria-pressed={pressed}
    aria-label={hideLabel ? label : undefined} title={title ?? (hideLabel ? label : undefined)}>
    {icon && <Icon name={icon}/>}{!hideLabel && <span>{label}</span>}{children}
  </button>;
}

/** Always says which one in words, so colour and line style only repeat it. */
export function KindTag({ kind }: { kind: Kind }) {
  return <span className={`kind ${kind.toLowerCase()}`}>{kind}</span>;
}

export function Source({ graphs, id, kind }: { graphs: Graph[]; id: string; kind: Kind }) {
  return <span className="source"><KindTag kind={kind}/> <SourceName graphs={graphs} id={id}/></span>;
}
/** Where something comes from. The version stays in one piece when that takes two lines. */
export function SourceName({ graphs, id }: { graphs: Graph[]; id: string }) {
  const name = from(graphs, id), at = name.lastIndexOf(", ") + 1;
  return <span>{at ? <>{name.slice(0, at)} <span className="whole-word">{name.slice(at + 1)}</span></> : name}</span>;
}

/** Outlines of a card on the canvas. They differ at the ends, where they leave the name its room. */
export const SHAPES = {
  card: { shape: "round-rectangle", radius: 8 }, pill: { shape: "round-rectangle", radius: 22 }, cut: { shape: "cut-rectangle", radius: 9 }, barrel: { shape: "barrel", radius: 8 },
  pointed: { shape: "polygon", points: "-1 0 -0.87 -1 0.87 -1 1 0 0.87 1 -0.87 1" }, slanted: { shape: "polygon", points: "-0.88 -1 1 -1 0.88 1 -1 1" }, tag: { shape: "polygon", points: "-1 -1 0.85 -1 1 0 0.85 1 -1 1" },
};
/** Colour, icon and shape for each class. The three always go together. */
export interface Look { ink: string; fill: string; darkInk: string; darkFill: string; icon: IconName; shape: keyof typeof SHAPES }
const look = (ink: string, fill: string, darkInk: string, darkFill: string, icon: IconName, shape: keyof typeof SHAPES): Look => ({ ink, fill, darkInk, darkFill, icon, shape });
const LOOKS = [
  look("#0b5f57", "#dff3ef", "#9be8db", "#123f3b", "diamond", "card"),
  look("#4b3f9e", "#ebe8fb", "#cbc3ff", "#2f2a5c", "cube", "pointed"),
  look("#8a4b08", "#fdeed6", "#ffd39a", "#4a3012", "ring", "slanted"),
  look("#1a5c97", "#dcecfa", "#a8d6ff", "#173a58", "drop", "pill"),
  look("#9c2f55", "#fbe4ec", "#ffb8cf", "#52203a", "bars", "tag"),
  look("#4a6420", "#eaf3d5", "#cfe6a0", "#32421a", "hexagon", "cut"),
  look("#a03a1c", "#fde8e0", "#ffbfa8", "#55261a", "star", "barrel"),
];
const UNKNOWN = look("#4c5d68", "#e9eef1", "#c3d0d8", "#2b3a43", "dot", "card");
const TERMS: Record<string, IconName> = { class: "class", relationship: "out", rule: "rule" };

/** Looks for the classes a reader may see. The first ones in label order get the most distinct ones. Later ones pair a colour with another icon, so 49 classes can be told apart. */
export function looks(classes: { item: Item; count?: number }[]) {
  const places = new Map(classes.filter(({ count }) => count !== 0).map(({ item }, i) => [item.id, i]));
  return (item: Item): Look => {
    if (item.category !== "entity") return { ...UNKNOWN, icon: TERMS[item.category] };
    const place = item.type === undefined ? undefined : places.get(item.type);
    if (place === undefined) return UNKNOWN;
    const { icon, shape } = LOOKS[(place + Math.floor(place / LOOKS.length)) % LOOKS.length];
    return { ...LOOKS[place % LOOKS.length], icon, shape };
  };
}
export type LookOf = ReturnType<typeof looks>;

export function Mark({ look: { ink, fill, darkInk, darkFill, icon }, size = 30 }: { look: Look; size?: number }) {
  const style = { "--ink": ink, "--fill": fill, "--dark-ink": darkInk, "--dark-fill": darkFill, width: size, height: size };
  return <span className="mark" style={style as React.CSSProperties}><Icon name={icon} size={Math.round(size * 0.6)}/></span>;
}

export function ItemRow({ item, lookOf, onClick, current, detail, aside }: {
  item: Item; lookOf: LookOf; onClick: () => void; current?: boolean; detail?: ReactNode; aside?: ReactNode;
}) {
  return <button type="button" className="item-row" onClick={onClick} aria-current={current || undefined}>
    <Mark look={lookOf(item)}/>
    <span><b>{item.label}</b><small>{item.code && item.code + " · "}{item.typeLabel}{detail}</small></span>
    {aside && <small className="aside">{aside}</small>}
    <Icon name="right" size={15}/>
  </button>;
}

/** Says how a list stands: loading, part of it, failed or stopped. Silent when it is complete. */
export function ListState<K extends Op>({ pages, what }: { pages: Pages<K>; what: string }) {
  const { last, loading, failed } = pages;
  const shown = pages.all.reduce((sum, page) => sum + page.returned, 0);
  let content: ReactNode = null;
  if (loading) content = <span className="loading">Loading {what}…</span>;
  else if (failed || last && !last.data) {
    content = <><span>{last ? explain(last, what) : `Couldn't load ${what}.`}</span>
      {!["not-found", "invalid", "expired", "unsupported"].includes(last?.reason ?? "") && <Button label="Try again" onClick={pages.retry}/>}</>;
  } else if (last && !last.complete) {
    const missing = absent(last.graphs);
    content = <>{(last.next || !missing) && <span>Showing {number(shown)}{last.total !== undefined && ` of ${number(last.total)}`}</span>}
      {last.next && <Button label="Show more" onClick={pages.more}/>}
      {missing && <><span>{missing}</span><Button label="Try again" onClick={pages.retry}/></>}</>;
  }
  return <div className="list-state" role="status">{content}</div>;
}

export function Dialog({ title, onClose, children, wide = false }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const element = useRef<HTMLDialogElement>(null);
  // A layout effect ends while the dialog is still on the page. Only then does the focus go back to where it was.
  useLayoutEffect(() => {
    const dialog = element.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={element} className={wide ? "dialog wide" : "dialog"} aria-label={title}
    onCancel={event => { event.preventDefault(); onClose(); }}
    onClick={event => { if (event.target === element.current) onClose(); }}>
    <div className="dialog-body">
      <header><h2>{title}</h2><Button icon="close" label="Close" hideLabel kind="quiet" onClick={onClose}/></header>
      {children}
    </div>
  </dialog>;
}

export function Copy({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return <Button icon={done ? "tick" : "link"} label={done ? "Copied" : label} onClick={() => {
    void navigator.clipboard.writeText(text).then(() => {
      setDone(true);
      setTimeout(() => setDone(false), 2000);
    });
  }}/>;
}

export function Logo({ size = 30 }: { size?: number }) {
  return <svg className="logo" width={size} height={size} viewBox="0 0 40 40" aria-hidden="true">
    <path d="M9 13 28 8l5 19-18 6ZM9 13l24 14M28 8 15 33" fill="none" stroke="currentColor" strokeWidth="2"/>
    <circle cx="9" cy="13" r="4.5" fill="currentColor"/><circle cx="28" cy="8" r="4.5" fill="currentColor"/>
    <circle cx="33" cy="27" r="4.5" fill="currentColor"/><circle className="logo-star" cx="15" cy="33" r="5.5"/>
  </svg>;
}
