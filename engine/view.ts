import { identifier, integer, list, map, oneOf, optional, shape, text } from "../contract/check.ts";
import { LIMITS } from "../contract/explorer.ts";
import type { View } from "../contract/session.ts";
import { ENTITY, type Scope } from "./scope.ts";

const kind = optional(oneOf("Original", "Calculated"));
const place = (value: unknown) =>
  Array.isArray(value) && value.length === 2 && value.every(number => Number.isFinite(number) && Math.abs(number) < 1e6);
const isShaped = shape({
  v: value => value === 1, seed: identifier, layout: oneOf("radial", "layers", "grid"), table: value => typeof value === "boolean", map: optional(value => value === true),
  steps: list(shape({
    id: identifier, predicate: identifier, direction: oneOf("in", "out"), pages: integer(1, LIMITS.graph / LIMITS.page),
    type: optional(identifier), origin: optional(text(1, 256)), kind,
  }), LIMITS.steps),
  path: optional(shape({ from: identifier, to: identifier, hops: integer(1, LIMITS.hops), kind })),
  evidence: optional(text(1, 260)), positions: optional(map(identifier, place, 500)), hidden: optional(list(identifier, 500)),
});

/** Whether this is a view at all. It says nothing about what anyone may see. */
export const isView = (value: unknown): value is View => isShaped(value);

/**
 * The part of a saved view that this reader can follow. What they can't see is dropped
 * without a word, whether it is hidden from them or gone from the release. Undefined when
 * they can't see where it starts, which is also the answer for a view that doesn't exist.
 */
export function visible(scope: Scope, view: View): View | undefined {
  const sees = (id: string) => {
    const item = scope.find(id);
    return item !== undefined && scope.at.category[item] === ENTITY;
  };
  if (!sees(view.seed)) return undefined;
  const { path, evidence, positions = {}, hidden = [] } = view;
  const result: View = {
    v: 1, seed: view.seed, layout: view.layout, table: view.table, ...(view.map ? { map: true } : {}),
    steps: view.steps.filter(({ id, predicate, direction }) => {
      const [item, relationship] = [scope.find(id), scope.find(predicate)];
      if (item === undefined || relationship === undefined) return false;
      const [start, end] = scope.along(item, direction, relationship);
      return end > start;
    }),
  };
  if (path && sees(path.from) && sees(path.to)) result.path = path;
  if (evidence && scope.findFact(evidence) !== undefined) result.evidence = evidence;
  const kept = Object.entries(positions).filter(([id]) => sees(id));
  if (kept.length) result.positions = Object.fromEntries(kept);
  if (hidden.some(sees)) result.hidden = hidden.filter(sees);
  return result;
}
