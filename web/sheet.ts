/** An endless sheet behind a window: where it is, how large, and what a mouse, fingers and a wheel do to it. */
import { useEffect, useRef, type MouseEvent, type PointerEvent, type RefObject } from "react";
import type { Point, Size } from "./layers";

/** Where the corner of the sheet is in the window, and how large everything on it. */
export interface View extends Point { zoom: number }
/** The part of a window that nothing else lies on. */
export interface Room extends Size { left: number; top: number }

const [FARTHEST, CLOSEST] = [0.04, 2.5];
/** Names of this size can be read, and smaller than that hardly. */
const [READABLE, LEAST] = [0.7, 0.5];

/** All of it in the middle, as large as there is room for. */
export function whole({ width, height }: Size, room: Room, window: Size): View {
  const zoom = Math.min(room.width / width, room.height / height, 1.12);
  return { zoom, x: Math.max(room.left, (window.width - width * zoom) / 2), y: Math.max(room.top, (window.height - height * zoom) / 2) };
}

/** Closer or farther, around a point of the window. */
export function zoomed({ x, y, zoom }: View, factor: number, at: Point): View {
  const next = Math.max(FARTHEST, Math.min(CLOSEST, zoom * factor));
  return { zoom: next, x: at.x - (at.x - x) * next / zoom, y: at.y - (at.y - y) * next / zoom };
}

/**
 * Moved as little as it takes to see the first of some spots, and the others if they fit. `size` is
 * that of one spot. When nobody has chosen how large things are, that may change until they fit.
 */
export function revealed(view: View, spots: Point[], size: Size, room: Room, isFree: boolean): View {
  const spanOf = (spots: Point[], side: "x" | "y") => {
    const places = spots.map(spot => spot[side]), half = (side === "x" ? size.width : size.height) / 2;
    return { from: Math.min(...places) - half, to: Math.max(...places) + half };
  };
  const [wide, tall] = [spanOf(spots, "x"), spanOf(spots, "y")], fits = Math.min(room.width / (wide.to - wide.from), room.height / (tall.to - tall.from));
  const middle = { x: room.left + room.width / 2, y: room.top + room.height / 2 };
  const { x, y, zoom } = isFree ? zoomed(view, Math.max(Math.min(fits, Math.max(view.zoom, READABLE)), LEAST) / view.zoom, middle) : view;
  const along = (side: "x" | "y", place: number, from: number, length: number) => {
    const all = spanOf(spots, side), first = spanOf(spots.slice(0, 1), side);
    /** The step that brings a span in between two edges. Of one that is too long, its middle. */
    const step = (span: typeof all) => (span.to - span.from) * zoom > length ? from + length / 2 - place - (span.from + span.to) / 2 * zoom
      : Math.max(from - place - span.from * zoom, 0) + Math.min(from + length - place - span.to * zoom, 0);
    place += step(all);
    return place + step(first);
  };
  return { zoom, x: along("x", x, room.left, room.width), y: along("y", y, room.top, room.height) };
}

/** Moved so far that no room is left empty on one side while something is cut off on the other. */
export function filled(view: View, { width, height }: Size, room: Room): View {
  const along = (place: number, from: number, length: number, size: number) => {
    const to = from + length - size;
    return Math.max(Math.min(from, to), Math.min(Math.max(from, to), place));
  };
  return { ...view, x: along(view.x, room.left, room.width, width * view.zoom), y: along(view.y, room.top, room.height, height * view.zoom) };
}

/** Fingers and the mouse move the sheet, a second finger and the wheel zoom. Letting go over something is no click on it. */
export function useGestures(window: RefObject<HTMLElement | null>, move: (dx: number, dy: number) => void, zoom: (factor: number, at: Point) => void) {
  const pointers = useRef(new Map<number, Point>()), start = useRef<Point>({ x: 0, y: 0 }), moved = useRef(false);
  const at = (event: { clientX: number; clientY: number }): Point => { const { left, top } = window.current!.getBoundingClientRect(); return { x: event.clientX - left, y: event.clientY - top }; };
  const wheel = useRef<(event: WheelEvent) => void>(undefined);
  wheel.current = event => { event.preventDefault(); zoom(Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.002)), at(event)); };
  useEffect(() => {
    // React listens to the wheel in a way that can't stop the page from scrolling.
    const element = window.current!, listen = (event: WheelEvent) => wheel.current!(event);
    element.addEventListener("wheel", listen, { passive: false });
    return () => element.removeEventListener("wheel", listen);
  }, [window]);
  const release = (event: PointerEvent) => { pointers.current.delete(event.pointerId); };
  return {
    onPointerDown: (event: PointerEvent) => {
      if (event.button) return;
      if (!pointers.current.size) [start.current, moved.current] = [at(event), false];
      pointers.current.set(event.pointerId, at(event));
    },
    onPointerMove: (event: PointerEvent) => {
      const before = pointers.current.get(event.pointerId), now = at(event);
      if (!before || !moved.current && Math.hypot(now.x - start.current.x, now.y - start.current.y) < 5) return;
      moved.current = true;
      window.current!.setPointerCapture(event.pointerId);
      const other = [...pointers.current].find(([id]) => id !== event.pointerId)?.[1];
      if (other) zoom(Math.hypot(now.x - other.x, now.y - other.y) / Math.max(Math.hypot(before.x - other.x, before.y - other.y), 1), other);
      else move(now.x - before.x, now.y - before.y);
      pointers.current.set(event.pointerId, now);
    },
    onPointerUp: release, onPointerCancel: release,
    onClickCapture: (event: MouseEvent) => {
      if (moved.current) event.stopPropagation();
      moved.current = false;
    },
  };
}
