/** Builds the app into dist/web and the server into dist/server. Both run without node_modules. */
import { cp, mkdir, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { basename } from "node:path";
import { engines } from "../package.json";

if (Bun.version !== engines.bun) throw new Error(`Procyon is built with Bun ${engines.bun}, and this is ${Bun.version}`);
await rm("dist", { recursive: true, force: true });
await mkdir("dist/web", { recursive: true });

const production = { "process.env.NODE_ENV": JSON.stringify("production") };
const web = await Bun.build({
  entrypoints: ["web/main.tsx"], outdir: "dist/web", target: "browser", minify: true, define: production, naming: "[name]-[hash].[ext]",
});
const server = await Bun.build({
  entrypoints: ["server/host.ts", "server/demo.ts", "server/worker.ts", "server/sparql-process.ts", "sources/sql/sqlite.ts"], outdir: "dist/server", target: "bun", define: production, naming: "[name].[ext]",
});
if (!web.success || !server.success) throw new AggregateError([...web.logs, ...server.logs], "The build failed");
await cp("node_modules/oxigraph/web_bg.wasm", "dist/server/oxigraph.wasm");

const named = (extension: string) => web.outputs.map(output => basename(output.path)).find(name => name.endsWith(extension))!;
// Cytoscape adds an inline style unless it finds an element with this name. The style it wants
// is in style.css, so the page can forbid inline styles altogether.
await writeFile("dist/web/index.html", `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<meta id="__________cytoscape_stylesheet" name="generator" content="Procyon">
<title>Procyon</title>
<link rel="icon" href="/icon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/${named(".css")}">
<script type="module" src="/${named(".js")}"></script>
</head>
<body><div id="app"></div><noscript>Procyon needs JavaScript to draw and search the graph.</noscript></body>
</html>
`);
await cp("web/icon.svg", "dist/web/icon.svg");
if (existsSync("THIRD_PARTY_NOTICES.md")) await cp("THIRD_PARTY_NOTICES.md", "dist/web/licences.txt");
