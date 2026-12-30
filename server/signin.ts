import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import * as oidc from "openid-client";
import { shape, text, type Check } from "../contract/check.ts";
import type { Identity } from "./access.ts";
import { token } from "./sessions.ts";

/** Sign-in through a provider: send the browser away, then check what it comes back with. */
export interface ProviderSignIn {
  mode: "oidc";
  /** Where to send the browser, and a sealed note it carries until it returns. */
  begin(): Promise<{ location: string; note: string }>;
  finish(callback: URL, note: string): Promise<Identity | undefined>;
}
/** Sign-in on one's own computer, for the demo or for one's own files: a code that works once. */
export interface CodeSignIn {
  mode: "demo" | "local";
  redeem(code: unknown): Identity | undefined;
}
export type SignIn = ProviderSignIn | CodeSignIn;

/** An HTTPS address with nothing hidden in it. */
export function secureUrl(value: string): URL {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) throw new Error("Not a plain HTTPS address");
  return url;
}

const FLOW_MINUTES = 5;
interface Flow { verifier: string; state: string; nonce: string; until: number }
const isFlow: Check = shape({ verifier: text(1, 256), state: text(1, 256), nonce: text(1, 256), until: Number.isFinite });

/**
 * Seals what a sign-in needs to remember into the browser's own cookie. The server keeps
 * nothing for someone who hasn't signed in yet, so nobody can fill it up from outside.
 */
class Seal {
  private readonly key = randomBytes(32);

  close(flow: Flow): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    const sealed = Buffer.concat([cipher.update(JSON.stringify(flow), "utf8"), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), sealed]).toString("base64url");
  }

  open(note: string): Flow | undefined {
    try {
      const data = Buffer.from(note, "base64url");
      const decipher = createDecipheriv("aes-256-gcm", this.key, data.subarray(0, 12));
      decipher.setAuthTag(data.subarray(12, 28));
      const flow: unknown = JSON.parse(Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString("utf8"));
      return isFlow(flow) && (flow as Flow).until > Date.now() ? flow as Flow : undefined;
    } catch {
      return undefined;
    }
  }
}

export interface Provider {
  /** This server's own address, as browsers see it. */
  origin: string;
  issuer: string;
  clientId: string;
  clientSecret: string;
  /** Other origins the provider serves its keys or tokens from. */
  origins?: string[];
}

/** OpenID Connect with PKCE. Only the configured provider is ever contacted. */
export async function providerSignIn({ origin, issuer, clientId, clientSecret, origins = [] }: Provider): Promise<ProviderSignIn> {
  if (secureUrl(origin).origin !== origin) throw new Error("The origin must have no path");
  const allowed = [secureUrl(issuer), ...origins.map(secureUrl)].map(url => url.origin);
  const config = await oidc.discovery(new URL(issuer), clientId, clientSecret, undefined, {
    timeout: 5,
    // Checks the signature of the identity token too, instead of trusting the connection alone.
    execute: [oidc.enableNonRepudiationChecks],
    [oidc.customFetch]: (address, { body, ...options }) => {
      if (!allowed.includes(new URL(address).origin)) throw new Error("The provider points to an address that isn't allowed");
      return fetch(address, { ...options, body: body as BodyInit | undefined, redirect: "error" });
    },
  });
  const { issuer: named, authorization_endpoint: authorize } = config.serverMetadata();
  if (named !== issuer || !authorize || !allowed.includes(new URL(authorize).origin)) throw new Error("Unexpected provider");
  const seal = new Seal();
  return {
    mode: "oidc",
    async begin() {
      const flow: Flow = {
        verifier: oidc.randomPKCECodeVerifier(), state: oidc.randomState(), nonce: oidc.randomNonce(),
        until: Date.now() + FLOW_MINUTES * 60_000,
      };
      const location = oidc.buildAuthorizationUrl(config, {
        redirect_uri: origin + "/callback", scope: "openid", state: flow.state, nonce: flow.nonce,
        code_challenge: await oidc.calculatePKCECodeChallenge(flow.verifier), code_challenge_method: "S256",
      });
      return { location: location.href, note: seal.close(flow) };
    },
    async finish(callback, note) {
      const flow = seal.open(note);
      if (!flow) return undefined;
      const tokens = await oidc.authorizationCodeGrant(config, callback, {
        pkceCodeVerifier: flow.verifier, expectedState: flow.state, expectedNonce: flow.nonce, idTokenExpected: true,
      });
      const claims = tokens.claims();
      return claims && claims.iss === issuer && claims.sub ? { issuer, subject: claims.sub } : undefined;
    },
  };
}

/** Each code works once and is then replaced. `changed` hears about every new one. */
export function codeSignIn(mode: CodeSignIn["mode"], issuer: string, people: string[], changed: (person: string, code: string) => void): CodeSignIn {
  const codes = new Map<string, string>();
  const issue = (person: string) => {
    const code = token();
    codes.set(code, person);
    changed(person, code);
  };
  people.forEach(issue);
  return {
    mode,
    redeem(code) {
      const subject = typeof code === "string" ? codes.get(code) : undefined;
      if (subject === undefined) return undefined;
      codes.delete(code as string);
      issue(subject);
      return { issuer, subject };
    },
  };
}
