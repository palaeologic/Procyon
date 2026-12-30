import { readdirSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";

/** Nothing loads from anywhere else, nothing runs inline, and no other site can frame or read this one. */
const SECURITY = {
  "content-security-policy": [
    "default-src 'none'", "script-src 'self'", "style-src 'self'", "img-src 'self' data:", "connect-src 'self'",
    "manifest-src 'self'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
    "require-trusted-types-for 'script'", "trusted-types 'none'",
  ].join("; "),
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
  "permissions-policy": "camera=(), geolocation=(), microphone=(), payment=(), usb=()",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
};
const PRIVATE = { ...SECURITY, "cache-control": "no-store" };
/** Longest request. */
export const MOST_BYTES = 64 * 1024;

export const json = (value: unknown, status = 200, extra: HeadersInit = {}) => body(JSON.stringify(value), status, extra);
export const body = (text: string, status = 200, extra: HeadersInit = {}) =>
  new Response(text, { status, headers: { ...PRIVATE, "content-type": "application/json", ...extra } });
export const empty = (status: number, extra: HeadersInit = {}) => new Response(null, { status, headers: { ...PRIVATE, ...extra } });
/** One answer for everything that isn't there, or isn't there for this reader. */
export const missing = () => json({ error: "Not found" }, 404);

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml", ".txt": "text/plain; charset=utf-8",
};

/** The built app sits beside the built server. From source, it is in dist. */
export const webDirectory = join(import.meta.dir, import.meta.url.endsWith(".ts") ? "../dist/web" : "../web");

/** The built app, read once. Only files found here can ever be served. */
export function readAssets(directory: string): Map<string, Response> {
  const assets = new Map<string, Response>();
  for (const name of readdirSync(directory)) {
    const type = TYPES[extname(name)];
    if (!type) continue;
    // Names with a digest never change what they hold, so browsers may keep them.
    const keep = /-[a-z0-9]{8,}\./.test(name) ? "public, max-age=31536000, immutable" : "no-store";
    const headers = { ...SECURITY, "content-type": type, "cache-control": keep };
    assets.set(name === "index.html" ? "/" : "/" + name, new Response(readFileSync(join(directory, name)), { headers }));
  }
  if (!assets.has("/")) throw new Error("The app hasn't been built");
  return assets;
}

/**
 * Cookies that scripts can't read and other sites can't send. In a deployment they are tied to
 * HTTPS and this host. Browsers don't tell ports apart, so on one's own computer the name does.
 */
export function cookies(origin: string) {
  const { protocol, port } = new URL(origin);
  const secure = protocol === "https:";
  const prefix = secure ? "__Host-procyon-" : `procyon-${port}-`;
  return {
    set: (name: string, value: string, seconds: number) =>
      `${prefix}${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${seconds}${secure ? "; Secure" : ""}`,
    get: (request: Request, name: string) => new Bun.CookieMap(request.headers.get("cookie") ?? "").get(prefix + name) ?? undefined,
  };
}
