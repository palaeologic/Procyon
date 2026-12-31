import { useLayoutEffect, useRef, type ReactNode } from "react";

/** How far down someone was in an answer, for as long as that answer is kept. */
const places = new WeakMap<object, number>();

/** The middle of a pane, which scrolls while its head stays. Whoever comes back from a record finds the answer where they left it. */
export function PaneBody({ answer, label, className = "", busy, children }: { answer: object; label: string; className?: string; busy?: boolean; children: ReactNode }) {
  const element = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { element.current!.scrollTop = places.get(answer) ?? 0; }, [answer]);
  return <div ref={element} className={`pane-body ${className}`} role="region" aria-label={label} aria-busy={busy} tabIndex={0}
    onScroll={event => { places.set(answer, event.currentTarget.scrollTop); }}>{children}</div>;
}
