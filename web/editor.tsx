import { memo, useMemo, type CSSProperties, type KeyboardEvent, type RefObject } from "react";
import { paint, type Piece } from "./paint";
import type { Language } from "./programs";

/** Where a query can't be understood. Lines and columns start with 1. */
export interface Place { line?: number; column?: number }
type Area = RefObject<HTMLTextAreaElement | null>;

/**
 * A field for queries, with line numbers and colours. The browser's own field does the typing, selecting and undoing.
 * Its letters are clear, and a coloured copy lies exactly on them, which nobody can click and no screen reader reads.
 */
export function Editor({ area, label, language, text, write, run, mistakes, hint }: {
  area: Area; label: string; language: Language; text: string; write: (text: string) => void; run: () => void; mistakes: Place[]; hint: string;
}) {
  const lines = useMemo(() => paint(text, language), [text, language]);
  /** Keeps lines in place while someone types. Tab does what it does everywhere, so the keyboard is never caught in here. */
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const { key, nativeEvent, ctrlKey, metaKey, shiftKey, altKey, currentTarget: { value, selectionStart, selectionEnd } } = event;
    if (nativeEvent.isComposing || key === "Enter" && (shiftKey || altKey)) return;
    const line = value.slice(0, selectionStart).split("\n").at(-1)!, indent = /^ */.exec(line)![0], opens = /[{(]$/.test(line);
    const type = (added: string, from = selectionStart) => { event.preventDefault(); insert(area, added, from, selectionEnd); };
    if (key === "Enter" && (ctrlKey || metaKey)) {
      event.preventDefault();
      run();
    } else if (key === "Enter" && (indent || opens)) type("\n" + indent + (opens ? "  " : ""));
    else if (key === "}" && indent.length >= 2 && indent === line) type("}", selectionStart - 2);
  };
  return <div className="editor"><div className="layers" style={{ "--digits": Math.max(String(lines.length).length, 2) } as CSSProperties}>
    <textarea key={language} ref={area} id="query" aria-label={label} aria-describedby={hint} aria-invalid={mistakes.length > 0 || undefined} value={text} placeholder="Write a query here, or start with an example"
      spellCheck={false} autoCapitalize="off" autoComplete="off" autoCorrect="off" onChange={event => write(event.target.value)} onKeyDown={onKeyDown}/>
    <pre aria-hidden="true">{lines.map((pieces, i) => <Line key={i} pieces={pieces} mistake={mistakes.find(({ line }) => line === i + 1)?.column}/>)}</pre>
  </div></div>;
}

/** Only the lines that changed are drawn again, so a long query is as quick to write as a short one. */
const Line = memo(function Line({ pieces, mistake }: { pieces: Piece[]; mistake?: number }) {
  const text = pieces.map(([part]) => part).join("");
  return <span className={mistake ? "line wrong" : "line"}>
    {pieces.map(([part, paint], i) => paint ? <span key={i} className={"paint-" + paint}>{part}</span> : part)}
    {mistake && <span className="slip">{text.slice(0, mistake - 1)}<u>{/^[^\s(){}[\],;]*/.exec(text.slice(mistake - 1))![0] || text[mistake - 1]}</u></span>}
  </span>;
}, (old, next) => old.mistake === next.mistake && old.pieces.length === next.pieces.length && old.pieces.every(([part, paint], i) => part === next.pieces[i][0] && paint === next.pieces[i][1]));

/** Types for the reader, which is the only change to a field that undo can take back. */
export function insert(area: Area, text: string, from = 0, to = area.current!.value.length) {
  area.current!.focus();
  area.current!.setSelectionRange(from, to);
  document.execCommand("insertText", false, text);
}

/** Brings a mistake into view and selects it. */
export function goTo(area: Area, { line = 1, column = 1 }: Place) {
  const { value, nextElementSibling: copy } = area.current!, place = value.split("\n").slice(0, line - 1).join("\n").length + (line > 1 ? 1 : 0) + column - 1;
  area.current!.focus({ preventScroll: true });
  area.current!.setSelectionRange(place, place + 1);
  copy!.children[line - 1]?.scrollIntoView({ block: "nearest" });
}
