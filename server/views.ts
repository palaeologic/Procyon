import { SQL } from "bun";
import type { View } from "../views.ts";
import { token, validId } from "./access.ts";
import { type Scope, groupKey } from "../engine/scope.ts";

const keys = (value: object, accepted: string[]) =>
  value && Object.keys(value).every(key => accepted.includes(key));

// A link contains instructions only. Reconstruct from the reader's index, never
// return the owner's raw payload even when a step has become unavailable.
export function project(scope: Scope, view: View, saving = false): View | undefined {
  const has = (id: string) => validId(id) && scope.items.get(id)?.category === "entity";
  if (!keys(view, ["seed", "steps", "layout", "table", "path", "evidence"]) ||
      !has(view.seed) || !["radial", "grid", "layers"].includes(view.layout) ||
      typeof view.table !== "boolean" || !Array.isArray(view.steps) || view.steps.length > 40) return;
  const result: View = { seed: view.seed, steps: [], layout: view.layout, table: view.table };
  let pages = 0;
  for (const step of view.steps) {
    if (!keys(step, ["id", "predicate", "direction", "type", "origin", "pages"]) ||
        !Number.isInteger(step.pages) || step.pages < 1 || (pages += step.pages) > 80 ||
        !["out","in"].includes(step.direction) || !validId(step.id) || !validId(step.predicate)) return;
    const link = scope.links.get(step.id)?.get(groupKey(step.direction, step.predicate));
    let count = 0;
    for (const [id, evidence] of link?.neighbours ?? []) {
      if (step.type !== undefined && scope.items.get(id)?.type !== step.type) continue;
      if (step.origin !== undefined && !evidence.some(f => scope.origins.get(f.graph) === step.origin)) continue;
      count++;
    }
    if (count) result.steps.push({ ...step, pages: Math.min(step.pages, Math.ceil(count / 25)) });
    else if (saving) return;
  }
  if (view.path !== undefined) {
    const path = view.path;
    if (!keys(path, ["from","to","depth"]) || !Number.isInteger(path.depth) ||
        path.depth < 1 || path.depth > 4) return;
    if (has(path.from) && has(path.to)) result.path = path;
    else if (saving) return;
  }
  if (view.evidence !== undefined) {
    if (validId(view.evidence) && scope.proofs.has(view.evidence)) result.evidence = view.evidence;
    else if (saving) return;
  }
  return result;
}

export interface Views {
  save(owner: string, view: View, shared: boolean): Promise<string>;
  load(owner: string, id: string): Promise<View | undefined>;
  list(owner: string): Promise<string[]>;
}

export class DemoViews implements Views {
  private entries = new Map<string, { owner: string; shared: boolean; view: View }>();
  async save(owner: string, view: View, shared: boolean) {
    if (this.entries.size >= 1000) throw Error("Full");
    const id = token();
    this.entries.set(id, { owner, shared, view });
    return id;
  }
  async load(owner: string, id: string) {
    const row = this.entries.get(id);
    return row && (row.owner === owner || row.shared) ? row.view : undefined;
  }
  async list(owner: string) {
    return [...this.entries].filter(([,v]) => v.owner === owner).map(([id]) => id).reverse().slice(0,50);
  }
}

export class PgViews implements Views {
  private sql: SQL;
  constructor(url: string) {
    const u = new URL(url);
    if (!["postgresql:", "postgres:"].includes(u.protocol) || u.search)
      throw Error("Expected PostgreSQL without connection overrides");
    this.sql = new SQL(url, { tls: { rejectUnauthorized: true }, connectionTimeout: 3 });
  }
  async save(owner: string, view: View, shared: boolean) {
    const id = token();
    await this.sql`INSERT INTO procyon_views (id, owner_id, instructions, shared)
      VALUES (${id},${owner},${JSON.stringify(view)}::jsonb,${shared})`;
    return id;
  }
  async load(owner: string, id: string): Promise<View | undefined> {
    const rows = await this.sql`SELECT instructions FROM procyon_views
      WHERE id=${id} AND (owner_id=${owner} OR shared)`;
    return rows[0]?.instructions;
  }
  async list(owner: string): Promise<string[]> {
    const rows = await this.sql`SELECT id FROM procyon_views WHERE owner_id=${owner}
      ORDER BY created_at DESC LIMIT 50`;
    return rows.map((r:{id:string}) => r.id);
  }
}
