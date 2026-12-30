import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import type { ProviderSignIn } from "../server/signin.ts";
import { providerSignIn, secureUrl } from "../server/signin.ts";
import { clean, people, server } from "./setup.ts";
import { resolve } from "../server/access.ts";

const origin = "https://explorer.example.org";
const issuer = "https://identity.example.org";
const client = { origin, issuer, clientId: "explorer", clientSecret: "test" };
const keys = generateKeyPair("RS256");
const other = generateKeyPair("RS256");

let network: { mockRestore: () => void } | undefined;
afterEach(() => { network?.mockRestore(); clean(); });

interface Provider { token?: string; keys?: string; issuer?: string; claims?: Record<string, unknown>; forged?: boolean; expired?: boolean }

/**
 * A provider that exists only in this test. Everything else is real: discovery, PKCE,
 * claim checks and signature checks run in the same code as in a deployment.
 */
async function provider(options: Provider = {}, origins?: string[]) {
  const { publicKey } = await keys;
  const { privateKey } = await (options.forged ? other : keys);
  const requests: string[] = [];
  let expected: URLSearchParams;
  const reply = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    requests.push(url.href);
    if (url.pathname === "/.well-known/openid-configuration") {
      return Response.json({
        issuer: options.issuer ?? issuer, authorization_endpoint: issuer + "/authorize", token_endpoint: (options.token ?? issuer) + "/token",
        jwks_uri: (options.keys ?? issuer) + "/keys", response_types_supported: ["code"], subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"], code_challenge_methods_supported: ["S256"],
      });
    }
    if (url.pathname === "/keys") return Response.json({ keys: [{ ...await exportJWK(publicKey), kid: "1", alg: "RS256" }] });
    const form = new URLSearchParams(await request.text());
    expect(createHash("sha256").update(form.get("code_verifier")!).digest("base64url")).toBe(expected.get("code_challenge")!);
    expect(form.get("redirect_uri")).toBe(origin + "/callback");
    const now = Math.floor(Date.now() / 1000) - (options.expired ? 7200 : 0);
    const jwt = await new SignJWT({
      iss: issuer, aud: client.clientId, sub: "reader-1", iat: now, exp: now + 600, nonce: expected.get("nonce"),
      email: "ignored@example.org", ...options.claims,
    }).setProtectedHeader({ alg: "RS256", kid: "1" }).sign(privateKey);
    return Response.json({ access_token: randomUUID(), token_type: "Bearer", id_token: jwt });
  };
  network = spyOn(globalThis, "fetch").mockImplementation(Object.assign(reply, { preconnect: () => {} }));
  const signIn = await providerSignIn({ ...client, origins });
  const begin = async () => {
    const { location, note } = await signIn.begin();
    expected = new URL(location).searchParams;
    const callback = new URL(origin + "/callback");
    callback.searchParams.set("code", randomUUID());
    callback.searchParams.set("state", expected.get("state")!);
    return { location: new URL(location), note, callback };
  };
  return { signIn, begin, requests };
}
const finish = (signIn: ProviderSignIn, callback: URL, note: string) => signIn.finish(callback, note).catch(() => undefined);

describe("OpenID Connect", () => {
  test("identifies a person by issuer and subject, with PKCE, state and nonce", async () => {
    const { signIn, begin } = await provider();
    const { location, note, callback } = await begin();
    expect(location.origin + location.pathname).toBe(issuer + "/authorize");
    expect(Object.fromEntries(location.searchParams)).toMatchObject({ scope: "openid", code_challenge_method: "S256", redirect_uri: origin + "/callback" });
    expect(note).not.toContain(location.searchParams.get("nonce")!);
    expect(await finish(signIn, callback, note)).toEqual({ issuer, subject: "reader-1" });
  });

  test("refuses a wrong state, nonce, audience, issuer or signature, and an expired token", async () => {
    for (const options of [{ claims: { nonce: "wrong" } }, { claims: { aud: "someone-else" } }, { claims: { iss: "https://other.example.org" } },
      { forged: true }, { expired: true }] satisfies Provider[]) {
      const { signIn, begin } = await provider(options);
      const { note, callback } = await begin();
      expect(await finish(signIn, callback, note)).toBeUndefined();
      network?.mockRestore();
    }
    const { signIn, begin } = await provider();
    const { note, callback } = await begin();
    callback.searchParams.set("state", "wrong");
    expect(await finish(signIn, callback, note)).toBeUndefined();
  });

  test("refuses a note that is missing, changed, or made by another server", async () => {
    const { signIn, begin } = await provider();
    const { note, callback } = await begin();
    const theirs = (await (await providerSignIn(client)).begin()).note;
    for (const bad of ["", "x", note.slice(0, -2) + "AA", theirs]) expect(await finish(signIn, callback, bad)).toBeUndefined();
  });

  test("contacts only the provider it was given, and origins listed with it", async () => {
    await expect(provider({ issuer: "https://other.example.org" })).rejects.toThrow();
    network?.mockRestore();
    const elsewhere = "https://keys.example.net";
    const refused = await provider({ token: elsewhere });
    const first = await refused.begin();
    expect(await finish(refused.signIn, first.callback, first.note)).toBeUndefined();
    expect(refused.requests.some(url => url.startsWith(elsewhere))).toBe(false);
    network?.mockRestore();
    const allowed = await provider({ token: elsewhere, keys: elsewhere }, [elsewhere]);
    const second = await allowed.begin();
    expect(await finish(allowed.signIn, second.callback, second.note)).toEqual({ issuer, subject: "reader-1" });
  });

  test("works through the browser, with cookies tied to HTTPS and this host", async () => {
    const { signIn, begin } = await provider();
    const access = { decide: () => Promise.resolve(resolve(people, { issuer: "urn:test", subject: "Reader" })) };
    const { send } = server({ access, options: { signIn: { ...signIn, begin: signIn.begin }, origins: [origin] } });
    const visit = (path: string, cookie = "") => send(path, { cookie, headers: { host: "explorer.example.org" } });
    const started = await visit("/sign-in");
    expect(started.status).toBe(303);
    expect(started.headers.get("set-cookie")).toMatch(/^__Host-procyon-flow=[^;]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=300; Secure$/);

    const { note, callback } = await begin();
    const back = await visit("/callback" + callback.search, "__Host-procyon-flow=" + note);
    expect([back.status, back.headers.get("location")]).toEqual([303, "/"]);
    const [session, flow] = back.headers.getSetCookie();
    expect(session).toMatch(/^__Host-procyon-session=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=3600; Secure$/);
    expect(flow).toContain("Max-Age=0");
    expect(back.headers.get("strict-transport-security")).toBeTruthy();

    const failed = await visit("/callback?error=access_denied");
    expect(failed.headers.get("location")).toBe("/#sign-in=failed");
    expect(failed.headers.getSetCookie().some(cookie => cookie.includes("session"))).toBe(false);
  });
});

test("addresses must be plain HTTPS", () => {
  for (const bad of ["http://example.org", "https://user@example.org", "https://example.org/?a=1", "https://example.org/#x", "example.org"]) {
    expect(() => secureUrl(bad)).toThrow();
  }
});
