import { randomBytes } from "node:crypto";
import { keyOf, type Identity } from "./access.ts";

export const token = () => randomBytes(32).toString("base64url");

export interface SignedIn extends Identity { until: number }

/** Who is signed in. Kept in memory, so signing out or restarting the server ends a session for good. */
export class Sessions {
  private readonly open = new Map<string, SignedIn>();

  constructor(private readonly minutes: number, private readonly most = 10_000, private readonly perPerson = 20) {}

  /** Undefined when the server holds as many sessions as it will. */
  start(who: Identity): { token: string; seconds: number } | undefined {
    const now = Date.now();
    const mine: string[] = [];
    for (const [id, session] of this.open) {
      if (session.until <= now) this.open.delete(id);
      else if (keyOf(session) === keyOf(who)) mine.push(id);
    }
    // Someone who never signs out loses their oldest session, not everyone's chance to sign in.
    if (mine.length >= this.perPerson) this.open.delete(mine[0]);
    if (this.open.size >= this.most) return undefined;
    const id = token();
    this.open.set(id, { issuer: who.issuer, subject: who.subject, until: now + this.minutes * 60_000 });
    return { token: id, seconds: this.minutes * 60 };
  }

  find(id: string | undefined): SignedIn | undefined {
    const session = id === undefined ? undefined : this.open.get(id);
    return session && session.until > Date.now() ? session : undefined;
  }

  /** Says whose it was, also when its time had just run out. */
  end(id: string | undefined): SignedIn | undefined {
    const session = id === undefined ? undefined : this.open.get(id);
    if (session) this.open.delete(id!);
    return session;
  }

  endAll(who: Identity) {
    for (const [id, session] of this.open) if (keyOf(session) === keyOf(who)) this.open.delete(id);
  }
}
