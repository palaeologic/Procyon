import { describe, expect, test } from "bun:test";
import { filled, revealed, whole, zoomed, type View } from "./sheet";

const room = { left: 60, top: 20, width: 720, height: 560 }, card = { width: 116, height: 44 };
/** Where a point of the sheet is in the window. */
const seen = ({ x, y, zoom }: View, at: { x: number; y: number }) => ({ x: x + at.x * zoom, y: y + at.y * zoom });
const isInside = (view: View, at: { x: number; y: number }) => {
  const { x, y } = seen(view, at), [w, h] = [card.width / 2 * view.zoom, card.height / 2 * view.zoom];
  return x - w >= room.left - 0.01 && x + w <= room.left + room.width + 0.01 && y - h >= room.top - 0.01 && y + h <= room.top + room.height + 0.01;
};

describe("the sheet", () => {
  test("shows everything in the middle, and small things not larger than they are", () => {
    expect(whole({ width: 1440, height: 400 }, room, { width: 800, height: 600 })).toEqual({ zoom: 0.5, x: 60, y: 200 });
    expect(whole({ width: 100, height: 100 }, room, { width: 800, height: 600 })).toEqual({ zoom: 1.12, x: 344, y: 244 });
  });

  test("zooms around the pointer, and has an end in both directions", () => {
    const view = { x: 10, y: 20, zoom: 0.8 }, at = { x: 300, y: 200 }, next = zoomed(view, 1.5, at);
    expect(next.zoom).toBeCloseTo(1.2);
    expect((at.x - next.x) / next.zoom).toBeCloseTo((at.x - view.x) / view.zoom);
    expect(zoomed(view, 100, at).zoom).toBe(2.5);
    expect(zoomed(view, 0.0001, at).zoom).toBe(0.04);
  });

  test("stays where it is when something can be seen already", () => {
    const view = { x: 0, y: 0, zoom: 1 };
    expect(revealed(view, [{ x: 200, y: 200 }, { x: 400, y: 300 }], card, room, false)).toEqual(view);
  });

  test("moves as little as it takes, and never changes a size that someone has chosen", () => {
    const view = { x: 0, y: 0, zoom: 1 }, far = [{ x: 2000, y: 100 }, { x: 1700, y: 300 }];
    expect(revealed(view, far, card, room, false)).toEqual({ zoom: 1, x: 780 - 2058, y: 0 });
    // The others don't fit, but the first one always does.
    const next = revealed(view, [{ x: 3000, y: 900 }, { x: 0, y: 0 }], card, room, false);
    expect([next.zoom, isInside(next, { x: 3000, y: 900 })]).toEqual([1, true]);
  });

  test("makes room for what belongs together as long as nobody has chosen a size, down to one that can be read", () => {
    const view = { x: 0, y: 0, zoom: 0.9 }, near = [{ x: 500, y: 300 }, { x: 1400, y: 300 }], next = revealed(view, near, card, room, true);
    expect(near.every(spot => isInside(next, spot))).toBe(true);
    expect(next.zoom).toBeCloseTo(720 / 1016);
    expect(revealed(view, [{ x: 0, y: 0 }, { x: 5000, y: 0 }], card, room, true).zoom).toBeCloseTo(0.5);
    // On a phone everything together is tiny, so it comes closer.
    expect(revealed({ ...view, zoom: 0.3 }, near.slice(0, 1), card, room, true).zoom).toBeCloseTo(0.7);
  });

  test("leaves no room empty beside something that is cut off", () => {
    const large = { width: 1000, height: 400 };
    // Room was left on one side, and then on the other. Upwards everything fits, so nothing moves there.
    expect(filled({ x: 200, y: 50, zoom: 1 }, large, room)).toEqual({ x: 60, y: 50, zoom: 1 });
    expect(filled({ x: -500, y: 50, zoom: 1 }, large, room)).toEqual({ x: -220, y: 50, zoom: 1 });
    expect(filled({ x: -100, y: 50, zoom: 1 }, large, room)).toEqual({ x: -100, y: 50, zoom: 1 });
    expect(filled({ x: 100, y: 300, zoom: 0.5 }, large, room)).toEqual({ x: 100, y: 300, zoom: 0.5 });
    expect(filled({ x: 700, y: -90, zoom: 0.5 }, large, room)).toEqual({ x: 280, y: 20, zoom: 0.5 });
  });
});
