import { LIMITS } from "../contract/explorer.ts";
import type { View } from "../contract/session.ts";
import { identifier } from "./load.ts";
import { ENTITY, type Scope } from "./scope.ts";

const LAYOUTS: readonly unknown[] = ["radial", "layers", "grid"] satisfies View["layout"][];
export const VIEW_LIMITS = { steps: 40, pages: 80, positions: 500, hidden: 500 };

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const known = (value: unknown, fields: string[]): value is Record<string, unknown> =>
  isObject(value) && Object.keys(value).every(key => fields.includes(key));

/** Whether this is a view at all. Says nothing about what anyone may see. */
export function isView(value: unknown): value is View {
  if (!known(value, ["v", "seed", "steps", "layout", "table", "path", "evidence", "positions", "hidden"])) return false;
  const { v, seed, steps, layout, table, path, evidence, positions = {}, hidden = [] } = value;
  return v === 1 && identifier(seed) && LAYOUTS.includes(layout) && typeof table === "boolean" &&
    Array.isArray(steps) && steps.length <= VIEW_LIMITS.steps && steps.every(isStep) &&
    steps.reduce((sum, step) => sum + step.pages, 0) <= VIEW_LIMITS.pages &&
    (path === undefined || isPath(path)) &&
    (evidence === undefined || typeof evidence === "string" && evidence.length <= 260) &&
    isObject(positions) && Object.keys(positions).length <= VIEW_LIMITS.positions &&
    Object.entries(positions).every(([id, at]) => identifier(id) && Array.isArray(at) && at.length === 2 &&
      at.every(number => Number.isFinite(number) && Math.abs(number as number) < 1e6)) &&
    Array.isArray(hidden) && hidden.length <= VIEW_LIMITS.hidden && hidden.every(identifier);
}

function isStep(value: unknown): value is View["steps"][number] {
  return known(value, ["id", "predicate", "direction", "type", "origin", "kind", "pages"]) &&
    identifier(value.id) && identifier(value.predicate) && ["in", "out"].includes(value.direction as string) &&
    (value.type === undefined || identifier(value.type)) &&
    (value.origin === undefined || typeof value.origin === "string" && value.origin.length <= 256) &&
    (value.kind === undefined || ["Original", "Calculated"].includes(value.kind as string)) &&
    Number.isInteger(value.pages) && (value.pages as number) >= 1;
}

function isPath(value: unknown) {
  return known(value, ["from", "to", "hops", "kind"]) && identifier(value.from) && identifier(value.to) &&
    Number.isInteger(value.hops) && (value.hops as number) >= 1 && (value.hops as number) <= LIMITS.hops &&
    (value.kind === undefined || ["Original", "Calculated"].includes(value.kind as string));
}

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
  const { path, evidence, positions, hidden } = view;
  const kept = Object.entries(positions ?? {}).filter(([id]) => sees(id));
  const result: View = {
    v: 1, seed: view.seed, layout: view.layout, table: view.table,
    steps: view.steps.filter(({ id, predicate, direction }) => {
      const [item, relationship] = [scope.find(id), scope.find(predicate)];
      if (item === undefined || relationship === undefined) return false;
      const [start, end] = scope.along(item, direction, relationship);
      return end > start;
    }),
  };
  if (path && sees(path.from) && sees(path.to)) result.path = path;
  if (evidence && scope.findFact(evidence) !== undefined) result.evidence = evidence;
  if (kept.length) result.positions = Object.fromEntries(kept);
  if (hidden?.some(sees)) result.hidden = hidden.filter(sees);
  return result;
}
