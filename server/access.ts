import { readFile, stat } from "node:fs/promises";
import { identifier, list, map, oneOf, pattern, shape, text } from "../contract/check.ts";
import { CAPABILITIES, type AccessAnswer, type AccessCatalog, type AccessQuestion, type Capability } from "../contract/session.ts";
import { digest } from "../engine/digest.ts";
import type { ReleaseSource } from "./releases.ts";

/** Who someone is: an issuer and the name it gave them. Never an email address, which can be reassigned. */
export interface Identity { issuer: string; subject: string }
export const keyOf = ({ issuer, subject }: Identity) => digest(JSON.stringify([issuer, subject]));

/** The exact graphs one person may read now, and what else they may do. */
export interface Decision { graphs: string[]; capabilities: Capability[]; revision: string }
export interface AccessProvider {
  /** Rejects when it can't tell, which stops the answer. It never guesses. */
  decide(who: Identity): Promise<Decision>;
}

export const NOTHING: Decision = { graphs: [], capabilities: [], revision: "none" };

function decision(graphs: string[], capabilities: Capability[]): Decision {
  if (!graphs.length || !capabilities.includes("read")) return NOTHING;
  const [exact, able] = [[...new Set(graphs)].sort(), CAPABILITIES.filter(one => capabilities.includes(one))];
  return { graphs: exact, capabilities: able, revision: digest([...exact, "", ...able].join("\n")).slice(0, 32) };
}

const capability = oneOf(...CAPABILITIES);
const isCatalog = shape({
  v: value => value === 1, roles: map(identifier, list(capability)), audiences: map(identifier, list(identifier)),
  people: list(shape({ issuer: text(1, 2048), subject: text(1, 256), roles: list(identifier), audiences: list(identifier) })),
});

/** Resolves one person. Two entries for them, or a role or audience that isn't defined, means no access. */
export function resolve(catalog: AccessCatalog, who: Identity): Decision {
  const [person, ...others] = catalog.people.filter(one => one.issuer === who.issuer && one.subject === who.subject);
  if (!person || others.length) return NOTHING;
  const roles = person.roles.map(role => Object.hasOwn(catalog.roles, role) ? catalog.roles[role] : undefined);
  const audiences = person.audiences.map(name => Object.hasOwn(catalog.audiences, name) ? catalog.audiences[name] : undefined);
  if (![...roles, ...audiences].every(found => found !== undefined)) return NOTHING;
  return decision(audiences.flat() as string[], roles.flat() as Capability[]);
}

/** The built-in catalog. It is read again whenever the file changes, so an edit works at once. */
export class CatalogFile implements AccessProvider {
  private known?: { mark: string; catalog: AccessCatalog };

  constructor(private readonly path: string) {}

  async decide(who: Identity) {
    const { ino, size, mtimeNs } = await stat(this.path, { bigint: true });
    const mark = [ino, size, mtimeNs].join("-");
    if (this.known?.mark !== mark) {
      const catalog: unknown = JSON.parse(await readFile(this.path, "utf8"));
      if (!isCatalog(catalog)) throw new Error("The access catalog is not valid");
      this.known = { mark, catalog: catalog as AccessCatalog };
    }
    return resolve(this.known.catalog, who);
  }
}

/** Without access rules, everyone who can sign in may see everything that is live. The identity provider decides who that is. */
export class Everyone implements AccessProvider {
  constructor(private readonly releases: Pick<ReleaseSource, "live">) {}

  async decide() {
    const { graphs } = await this.releases.live();
    return decision(graphs.map(graph => graph.id), [...CAPABILITIES]);
  }
}

const isAnswer = shape({
  v: value => value === 1, issuer: text(1, 2048), subject: text(1, 256), graphs: list(identifier),
  capabilities: list(capability), revision: pattern(/^[\x21-\x7e]{1,128}$/), expiresAt: pattern(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/),
});

/** Asks a host's permission service. Its answer is used as it is, and never widened. */
export class PermissionService implements AccessProvider {
  /** Long enough to check twice within one request, short enough that nobody notices. */
  private static readonly KEEP = 5000;
  private readonly recent = new Map<string, { until: number; answer: Promise<Decision> }>();

  constructor(private readonly url: URL, private readonly token: string) {}

  async decide(who: Identity) {
    const key = keyOf(who), now = Date.now();
    for (const [old, { until }] of this.recent) if (until <= now) this.recent.delete(old);
    const known = this.recent.get(key);
    if (known) return known.answer;
    const asked = { until: now + PermissionService.KEEP, answer: this.ask(who) };
    this.recent.set(key, asked);
    asked.answer.catch(() => { if (this.recent.get(key) === asked) this.recent.delete(key); });
    return asked.answer;
  }

  private async ask({ issuer, subject }: Identity): Promise<Decision> {
    const question: AccessQuestion = { v: 1, issuer, subject };
    const response = await fetch(this.url, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(1500), body: JSON.stringify(question),
      headers: { "content-type": "application/json", authorization: "Bearer " + this.token },
    });
    if (!response.ok) throw new Error("The permission service refused to answer");
    const answer: unknown = await response.json();
    if (!isAnswer(answer)) throw new Error("The permission service gave an unusable answer");
    const { graphs, capabilities, expiresAt, ...about } = answer as AccessAnswer;
    if (about.issuer !== issuer || about.subject !== subject) throw new Error("The permission service answered about someone else");
    return Date.parse(expiresAt) > Date.now() + PermissionService.KEEP ? decision(graphs, capabilities) : NOTHING;
  }
}
