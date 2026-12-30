import { expect, spyOn, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { identityProvider } from "../server/auth.ts";

const app = "https://explorer.invalid";
const issuer = "https://identity.invalid";
const client = "explorer-test";
const key = generateKeyPair("RS256");

type Scenario = "valid" | "state" | "nonce" | "issuer" | "foreign-endpoint";

async function exercise(scenario: Scenario) {
  const { publicKey, privateKey } = await key;
  const code = randomUUID();
  const exp = Math.floor(Date.now() / 1000) + 600;
  const requests: string[] = [];
  let auth: URLSearchParams;
  // Only the transport is replaced. Discovery, PKCE, claims and signature checks use
  // the production adapter and real openid-client implementation throughout.
  const offline = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    requests.push(url.pathname);
    if (url.origin !== issuer) throw new Error("Unexpected origin");
    switch (url.pathname) {
      case "/.well-known/openid-configuration":
        return Response.json({
          issuer, authorization_endpoint: issuer + "/authorize",
          token_endpoint: (scenario === "foreign-endpoint" ? "https://other.invalid" : issuer) + "/token",
          jwks_uri: issuer + "/keys", response_types_supported: ["code"], subject_types_supported: ["public"],
          id_token_signing_alg_values_supported: ["RS256"], code_challenge_methods_supported: ["S256"],
        });
      case "/token": {
        expect(request.method).toBe("POST");
        const form = new URLSearchParams(await request.text());
        expect(form.get("grant_type")).toBe("authorization_code");
        expect(form.get("code") === code).toBe(true);
        expect(form.get("redirect_uri")).toBe(app + "/callback");
        const verifier = form.get("code_verifier");
        expect(verifier).toBeTruthy();
        expect(createHash("sha256").update(verifier!).digest("base64url")).toEqual(auth.get("code_challenge")!);
        const jwt = await new SignJWT({
          nonce: scenario === "nonce" ? randomUUID() : auth.get("nonce"),
          email: "ignored@example.invalid",
        }).setProtectedHeader({ alg: "RS256", kid: "local" })
          .setIssuer(scenario === "issuer" ? "https://other.invalid" : issuer)
          .setAudience(client).setSubject("reader").setIssuedAt().setExpirationTime(exp).sign(privateKey);
        return Response.json({ access_token: randomUUID(), token_type: "Bearer", id_token: jwt });
      }
      case "/keys":
        return Response.json({ keys: [{ ...await exportJWK(publicKey), kid: "local", alg: "RS256" }] });
      default:
        throw new Error("Unexpected request");
    }
  };
  const network = spyOn(globalThis, "fetch").mockImplementation(Object.assign(offline, {
    preconnect: () => { throw new Error("Unexpected connection"); },
  }));
  try {
    const adapter = await identityProvider(app, issuer, client, randomUUID());
    const { flow, location } = adapter.begin!();
    const authorization = new URL(location);
    expect(authorization.origin + authorization.pathname).toBe(issuer + "/authorize");
    auth = authorization.searchParams;
    expect(auth.get("nonce")).toBeTruthy();
    expect(auth.get("state")).toBeTruthy();
    expect(auth.get("code_challenge_method")).toBe("S256");
    expect(auth.get("scope")).toBe("openid");
    const callback = new URL(app + "/callback");
    callback.searchParams.set("state", scenario === "state" ? randomUUID() : auth.get("state")!);
    callback.searchParams.set("code", code);
    const finish = () => adapter.finish(callback, flow, undefined);
    if (scenario === "valid") {
      expect(await finish()).toEqual({ issuer, subject: "reader", until: exp * 1000 });
      expect(requests).toEqual(["/.well-known/openid-configuration", "/token", "/keys"]);
    } else {
      await expect(finish()).rejects.toThrow();
      expect(requests.includes("/token")).toBe(scenario === "nonce" || scenario === "issuer");
    }
    const before = requests.length;
    expect(await finish()).toBeUndefined();
    expect(requests).toHaveLength(before);
  } finally {
    network.mockRestore();
  }
}

test("OIDC accepts a signed, issuer-bound identity after local PKCE exchange", () => exercise("valid"));
for (const problem of ["state", "nonce", "issuer", "foreign-endpoint"] as const) {
  test("OIDC rejects an invalid " + problem + " and consumes the pending flow", () => exercise(problem));
}
