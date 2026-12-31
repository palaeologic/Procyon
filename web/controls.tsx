import { useState, type ReactNode } from "react";
import { Button } from "./parts";

/** The same controls in the same place on every canvas. `help` says what the keys do, and the canvas names it with `helpId`. */
export function Controls({ helpId, help, zoom, fit, all = "Show everything", what, pan, children }: {
  helpId: string; help: string; zoom: (closer: boolean) => void; fit: () => void; all?: string;
  /** What moves when someone moves the view, such as "the map". */
  what: string; pan: (x: number, y: number) => void; children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return <>
    <div className="canvas-tools" role="group" aria-label="View">
      <Button icon="add" label="Zoom in" hideLabel kind="quiet" onClick={() => zoom(true)}/>
      <Button icon="remove" label="Zoom out" hideLabel kind="quiet" onClick={() => zoom(false)}/>
      <Button icon="fit" label={all} hideLabel kind="quiet" onClick={fit}/>
      <Button icon="keyboard" label="Moving around" hideLabel kind="quiet" pressed={open} onClick={() => setOpen(!open)}/>
    </div>
    <div className={open ? "canvas-help" : "unseen"} id={helpId}>
      <p>{help}</p>
      {open && <Steps title={`Move ${what}`} go={([x, y]) => pan(-80 * x, -80 * y)}/>}
      {open && children}
    </div>
  </>;
}

/** Four buttons that do what dragging does, for people who can't drag. */
export function Steps({ title, go }: { title: string; go: (step: number[]) => void }) {
  return <div className="steps" role="group" aria-label={title}><span>{title}</span>
    <Button label="Left" onClick={() => go([-1, 0])}/><Button label="Right" onClick={() => go([1, 0])}/><Button label="Up" onClick={() => go([0, -1])}/><Button label="Down" onClick={() => go([0, 1])}/></div>;
}
