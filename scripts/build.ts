import { mkdir, writeFile } from "node:fs/promises";
import pkg from "../package.json";
if (Bun.version !== pkg.engines.bun) throw Error("Use the pinned Bun version");

await mkdir("dist", { recursive: true });
const built = await Bun.build({
  entrypoints: ["web/index.tsx"], outdir: "./dist", naming: "app.[ext]",
  target: "browser", minify: true,
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
});
if (!built.success) throw new AggregateError(built.logs, "UI build failed");
await writeFile("dist/index.html", `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Procyon Explorer</title><link rel="stylesheet" href="/app.css">
<script type="module" src="/app.js"></script></head>
<body><div id="root"></div></body></html>`);
