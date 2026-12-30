import * as oidc from "openid-client";
import { token, secureUrl, type Identity } from "./access.ts";

export interface Authenticator {
  mode: "local" | "oidc";
  begin?(): { flow: string; location: string };
  finish(url: URL, flow: string, code: unknown): Promise<(Identity & { until: number }) | undefined>;
}

// Only a configured HTTPS issuer may serve discovery, keys and token exchange.
// This adapter requires all provider endpoints on that issuer's origin.
export async function identityProvider(origin: string, issuer: string, clientId: string, secret: string): Promise<Authenticator> {
  const base = secureUrl(issuer);
  if (!secret || !clientId || secureUrl(origin).origin !== origin) throw Error("Missing OIDC configuration");
  const config = await oidc.discovery(base, clientId, secret, undefined, {
    timeout: 5, execute: [oidc.enableNonRepudiationChecks],
    [oidc.customFetch]: (url, init) => {
      if (new URL(url).origin !== base.origin) throw Error("Unapproved OAuth endpoint");
      return fetch(url, { ...init, body: init.body instanceof Uint8Array
        ? new Uint8Array(init.body) : init.body, redirect: "error" });
    },
  });
  const md = config.serverMetadata();
  if (md.issuer !== issuer || secureUrl(md.authorization_endpoint!).origin !== base.origin)
    throw Error("Unexpected issuer");
  const pending = new Map<string, { verifier: string; state: string; nonce: string; until: number }>();
  return {
    mode: "oidc",
    begin() {
      for (const [k,v] of pending) if (v.until <= Date.now()) pending.delete(k);
      if (pending.size >= 256) throw Error("Busy");
      const flow = token(), verifier = oidc.randomPKCECodeVerifier();
      const state = oidc.randomState(), nonce = oidc.randomNonce();
      pending.set(flow, { verifier, state, nonce, until: Date.now() + 180_000 });
      const challenge = new Bun.CryptoHasher("sha256").update(verifier).digest("base64url");
      const location = oidc.buildAuthorizationUrl(config, {
        scope: "openid", response_type: "code", redirect_uri: origin + "/callback",
        code_challenge_method: "S256", code_challenge: challenge, nonce, state,
      }).href;
      return { location, flow };
    },
    async finish(url, flow) {
      const saved = pending.get(flow);
      pending.delete(flow);
      if (!saved || saved.until <= Date.now()) return;
      const response = await oidc.authorizationCodeGrant(config, url, {
        pkceCodeVerifier: saved.verifier, expectedState: saved.state,
        expectedNonce: saved.nonce, idTokenExpected: true,
      });
      const claims = response.claims();
      if (!claims || claims.iss !== issuer || !claims.sub || !(claims.exp * 1000 > Date.now())) return;
      return { issuer, subject: claims.sub, until: claims.exp * 1000 };
    },
  };
}
