/** Sign-in, access and saved views. Everything here is per person and never cached. */
import type { Direction, Filters, Inputs } from "./explorer.ts";

/** `read` is needed for anything at all. The others switch on one feature each. */
export const CAPABILITIES = ["read", "save", "share", "export", "history", "propose", "query"] as const;
export type Capability = (typeof CAPABILITIES)[number];

export interface Session {
  /** `local` shows someone their own files on their own computer. */
  mode: "demo" | "local" | "oidc";
  name: string;
  title: string;
  /** Interpretation note the deployment wants beside every link. */
  notice?: string;
  capabilities: Capability[];
  /** A record to open first, if this reader may see it. */
  start?: string;
  /** Changes whenever this person's access changes. */
  revision: string;
  /** When this session ends, however active the reader is. */
  until: number;
}
export interface SignedOut { mode: Session["mode"]; title: string }

/** Lets a program ask in SPARQL and GraphQL as the person who made it. It is shown once, and does nothing else. */
export interface ProgramToken { token: string; until: number }
/** A question to start from, made from what this reader can see. `about` says in one sentence what its answer shows. */
export interface Example { language: "sparql" | "graphql"; title: string; about: string; query: string }

/**
 * A saved view is a list of instructions. It holds no results, labels, counts or access,
 * and is replayed against whatever the person opening it may see at that moment.
 */
export interface View {
  v: 1;
  seed: string;
  steps: Step[];
  layout: Layout;
  table: boolean;
  /** The map was on screen instead of the graph or the table. */
  map?: true;
  path?: Inputs["path"];
  /** Calculated fact whose explanation was on the canvas. */
  evidence?: string;
  /** Where the reader dragged items to. */
  positions?: Record<string, readonly [x: number, y: number]>;
  /** Items the reader took off the canvas. */
  hidden?: string[];
}
export type Step = Filters & { id: string; predicate: string; direction: Direction; pages: number };
export type Layout = "radial" | "layers" | "grid";

/** `label` names the starting record as this reader sees it now. It is never stored. */
export interface SavedView { id: string; label: string; steps: number; shared: boolean; savedAt: string }

/** Built-in access catalog: a file the operator keeps outside the repository. */
export interface AccessCatalog {
  v: 1;
  roles: Record<string, Capability[]>;
  /** Exact graphs behind each audience name. */
  audiences: Record<string, string[]>;
  /** One entry per person, matched by issuer and subject. Never by email. */
  people: { issuer: string; subject: string; roles: string[]; audiences: string[] }[];
}

/** What Explorer asks a host's permission service before every answer, and what it expects back. */
export interface AccessQuestion { v: 1; issuer: string; subject: string }
export interface AccessAnswer extends AccessQuestion {
  graphs: string[];
  capabilities: Capability[];
  revision: string;
  expiresAt: string;
}
