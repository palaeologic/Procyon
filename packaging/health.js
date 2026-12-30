// Health check of the container, which has no shell and no curl.
// Succeeds once the server has loaded a verified release. Usage: bun health.js [port]
const port = process.argv[2] ?? process.env.PROCYON_LISTEN?.split(":").at(-1) ?? "8060";
const ready = await fetch(`http://127.0.0.1:${port}/ready`, { redirect: "error", signal: AbortSignal.timeout(3000) })
  .then(response => response.ok, () => false);
process.exit(ready ? 0 : 1);
