import { SQL } from "bun";
import type { View } from "../contract/session.ts";
import { token } from "./sessions.ts";

export interface StoredView { id: string; view: View; shared: boolean; savedAt: string }

/** Where saved views live. `owner` and `reader` are digests of who someone is, never a name. */
export interface ViewStore {
  save(owner: string, view: View, shared: boolean): Promise<string | undefined>;
  /** A view its reader owns, or one its owner shared. */
  open(reader: string, id: string): Promise<View | undefined>;
  list(owner: string): Promise<StoredView[]>;
  remove(owner: string, id: string): Promise<void>;
}

/** Views one person may keep. */
const MOST = 100;

/** Keeps views until the process ends. For the demo and for tests. */
export class MemoryViews implements ViewStore {
  private readonly rows: (StoredView & { owner: string })[] = [];

  async save(owner: string, view: View, shared: boolean) {
    if ((await this.list(owner)).length >= MOST) return undefined;
    const id = token();
    this.rows.unshift({ id, owner, view, shared, savedAt: new Date().toISOString() });
    return id;
  }

  async open(reader: string, id: string) {
    return this.rows.find(row => row.id === id && (row.owner === reader || row.shared))?.view;
  }

  async list(owner: string) {
    return this.rows.filter(row => row.owner === owner);
  }

  async remove(owner: string, id: string) {
    const place = this.rows.findIndex(row => row.id === id && row.owner === owner);
    if (place >= 0) this.rows.splice(place, 1);
  }
}

/** The address as it was, or an error. Options in it could switch encryption off, so there may be none. */
export function plainAddress(address: string): string {
  const { protocol, search, hash } = new URL(address);
  if (!["postgres:", "postgresql:"].includes(protocol) || search || hash) throw new Error("Not a plain PostgreSQL address");
  return address;
}

/** Keeps views in PostgreSQL. The connection must be encrypted, to a server with a trusted certificate. */
export class PostgresViews implements ViewStore {
  private readonly sql: SQL;

  /** `authority` is the certificate of a private authority, for a server that no public one vouches for. */
  constructor(address: string, authority?: string) {
    this.sql = new SQL(plainAddress(address), { tls: { rejectUnauthorized: true, ...(authority ? { ca: authority } : {}) }, max: 8, connectionTimeout: 5, idleTimeout: 60 });
  }

  async save(owner: string, view: View, shared: boolean) {
    const id = token();
    const rows = await this.sql`
      INSERT INTO procyon_views (id, owner, instructions, shared)
      SELECT ${id}, ${owner}, ${JSON.stringify(view)}::jsonb, ${shared}
      WHERE (SELECT count(*) FROM procyon_views WHERE owner = ${owner}) < ${MOST}
      RETURNING id`;
    return rows.length ? id : undefined;
  }

  async open(reader: string, id: string): Promise<View | undefined> {
    const rows = await this.sql`SELECT instructions FROM procyon_views WHERE id = ${id} AND (owner = ${reader} OR shared)`;
    return rows[0] && asView(rows[0].instructions);
  }

  async list(owner: string): Promise<StoredView[]> {
    const rows: { id: string; instructions: unknown; shared: boolean; saved_at: Date }[] = await this.sql`
      SELECT id, instructions, shared, saved_at FROM procyon_views WHERE owner = ${owner} ORDER BY saved_at DESC LIMIT ${MOST}`;
    return rows.map(row => ({ id: row.id, view: asView(row.instructions), shared: row.shared, savedAt: row.saved_at.toISOString() }));
  }

  async remove(owner: string, id: string) {
    await this.sql`DELETE FROM procyon_views WHERE id = ${id} AND owner = ${owner}`;
  }

  close() {
    return this.sql.close();
  }
}

const asView = (stored: unknown) => (typeof stored === "string" ? JSON.parse(stored) : stored) as View;
