/**
 * How the graph feels with 2,000 records on it, and the map with 2,000 places: frames while
 * moving and zooming, and how long a key press or a click takes to show on screen. Needs a
 * build and Google Chrome.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Page } from "@playwright/test";
import { openPolicy } from "../engine/fixture.ts";
import { application, listen } from "../server/app.ts";
import { readAssets } from "../server/http.ts";
import { Pool } from "../server/pool.ts";
import { ReleaseDirectory } from "../server/releases.ts";
import { Sessions } from "../server/sessions.ts";
import { codeSignIn } from "../server/signin.ts";
import { MemoryViews } from "../server/views.ts";
import type { View } from "../contract/session.ts";
import { writeRelease } from "./release.ts";
import { HUB, synthetic } from "./synthetic.ts";

const PORT = 8098, ORIGIN = `http://127.0.0.1:${PORT}`;
const root = mkdtempSync(join(tmpdir(), "procyon-bench-"));
writeRelease(root, synthetic(50_000, 100_000, 5000, true));
const report = (event: string, detail?: string) => console.error(event, detail);
const releases = new ReleaseDirectory(root, report);
const pool = new Pool({ file: name => releases.file(name), policy: openPolicy, report });
const codes: string[] = [];
const server = listen(application({
  origins: [ORIGIN], signIn: codeSignIn("demo", "urn:bench", ["Reader"], (_, code) => codes.push(code)), releases, pool, report,
  access: { decide: async () => ({ graphs: ["terms", "a", "ac"], capabilities: ["read", "save"], revision: "1" }) },
  sessions: new Sessions(60), views: new MemoryViews(), assets: readAssets("dist/web"), title: "Bench", isolation: "workers",
}), "127.0.0.1", PORT);
const browser = await chromium.launch({ channel: "chrome", args: ["--enable-gpu"] });

const percentile = (values: number[], part: number) => [...values].sort((a, b) => a - b)[Math.min(Math.floor(values.length * part), values.length - 1)] ?? NaN;

/** Counts frames, and times what the browser reports about each event. */
async function instruments(page: Page) {
  await page.evaluate(() => {
    const store = window as unknown as { frames: number[]; events: number[] };
    store.frames = [];
    store.events = [];
    const tick = (time: number) => { store.frames.push(time); requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
    new PerformanceObserver(list => { for (const { duration } of list.getEntries()) store.events.push(duration); })
      .observe({ type: "event", durationThreshold: 16 } as PerformanceObserverInit);
  });
  const during = async (act: () => Promise<void>) => {
    await page.evaluate(() => { (window as unknown as { frames: number[] }).frames = []; });
    await act();
    const frames = await page.evaluate(() => (window as unknown as { frames: number[] }).frames);
    const gaps = frames.slice(1).map((time, i) => time - frames[i]);
    return `${(1000 * gaps.length / gaps.reduce((a, b) => a + b, 0)).toFixed(0)} frames a second, slowest ${Math.max(...gaps).toFixed(0)} ms`;
  };
  const latency = async (act: () => Promise<void>) => {
    await page.evaluate(() => { (window as unknown as { events: number[] }).events = []; });
    await act();
    await page.waitForTimeout(300);
    const events = await page.evaluate(() => (window as unknown as { events: number[] }).events);
    // Anything quicker than one frame isn't reported at all.
    return events.length ? `${percentile(events, 0.95).toFixed(0)} ms` : "under 16 ms";
  };
  return { during, latency };
}

async function measure(title: string, steps: View["steps"], deviceScaleFactor = 2) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor });
  await page.goto(`${ORIGIN}/#code=${codes.at(-1)}`);
  await page.getByRole("navigation", { name: "Sections" }).waitFor();
  const view: View = { v: 1, seed: HUB, steps, layout: "radial", table: false };
  const id = await page.evaluate(async view => {
    const response = await fetch("/views/save", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ view, shared: false }) });
    return (await response.json() as { id: string }).id;
  }, view);
  const start = performance.now();
  await page.goto(`${ORIGIN}/#view=${id}`);
  await page.locator(".detail-line small").waitFor({ timeout: 60_000 });
  const ready = performance.now() - start;
  await page.waitForTimeout(1500);
  const size = await page.locator(".detail-line small").innerText();

  const { during, latency } = await instruments(page);
  const box = (await page.locator(".drawing").boundingBox())!;
  const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const pan = await during(async () => {
    // Start in a corner, where there is background to drag instead of a record.
    await page.mouse.move(box.x + 70, box.y + box.height - 12);
    await page.mouse.down();
    for (let i = 0; i < 120; i++) await page.mouse.move(box.x + 70 + 2.5 * i, box.y + box.height - 12 - Math.abs(60 - i));
    await page.mouse.up();
  });
  const zoom = await during(async () => {
    await page.mouse.move(middle.x, middle.y);
    for (let i = 0; i < 90; i++) await page.mouse.wheel(0, i < 45 ? -40 : 40);
  });
  // The record in the middle, with every link attached to it.
  const drag = await during(async () => {
    await page.mouse.move(middle.x, middle.y);
    await page.mouse.down();
    for (let i = 0; i < 60; i++) await page.mouse.move(middle.x + 2 * i, middle.y + i);
    await page.mouse.up();
  });
  await page.waitForTimeout(400);
  await page.locator(".drawing").focus();
  const keys = await latency(async () => { for (let i = 0; i < 40; i++) await page.keyboard.press(["ArrowUp", "ArrowRight", "ArrowDown", "ArrowLeft"][Math.floor(i / 10)]); });
  const clicks = await latency(async () => {
    // Four different records a second, which is faster than anyone reads.
    for (let i = 0; i < 15; i++) {
      await page.mouse.click(middle.x - 150 + i * 20, middle.y - 90 + (i % 5) * 40);
      await page.waitForTimeout(250);
    }
  });
  console.log(`${title}: ${size}\n  opened in ${(ready / 1000).toFixed(1)} s\n  moving: ${pan}\n  zooming: ${zoom}\n  dragging the middle: ${drag}\n  key press to screen, p95: ${keys}\n  click to screen, p95: ${clicks}`);
  await page.close();
}

/** A class whose records are all over the world. The first 2,000 of its 12,500 places are drawn. */
async function measureMap() {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  await page.goto(`${ORIGIN}/#code=${codes.at(-1)}`);
  await page.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: "Ask" }).click();
  await page.getByLabel("Find", { exact: true }).selectOption("Allele");
  await page.getByRole("button", { name: "Find records" }).click();
  const start = performance.now();
  await page.getByRole("button", { name: "Map", exact: true }).click();
  const map = page.getByRole("application", { name: "Map of 2,000 places" });
  await map.waitFor();
  const ready = performance.now() - start;
  await page.waitForTimeout(1000);
  const { during, latency } = await instruments(page);
  const box = (await map.boundingBox())!, middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await map.focus();
  const pan = await during(async () => {
    await page.mouse.move(middle.x, middle.y);
    await page.mouse.down();
    for (let i = 0; i < 120; i++) await page.mouse.move(middle.x + 1.5 * i, middle.y + Math.abs(60 - i));
    await page.mouse.up();
  });
  const zoom = await during(async () => { for (let i = 0; i < 90; i++) await page.mouse.wheel(0, i < 45 ? -40 : 40); });
  await map.focus();
  const keys = await latency(async () => { for (let i = 0; i < 40; i++) await page.keyboard.press(["ArrowUp", "ArrowRight", "ArrowDown", "ArrowLeft"][Math.floor(i / 10)]); });
  console.log(`Map: 2,000 places of 12,500\n  opened in ${(ready / 1000).toFixed(1)} s\n  moving: ${pan}\n  zooming: ${zoom}\n  key press to screen, p95: ${keys}`);
  await page.close();
}

try {
  const links = { id: HUB, predicate: "recorded", direction: "out" } as const;
  await measure("Usual", [{ ...links, pages: 1 }]);
  await measure("Large", [{ ...links, pages: 20 }]);
  await measure("Largest", [{ ...links, pages: 80 }]);
  await measureMap();
} finally {
  await browser.close();
  pool.close();
  await server.stop(true);
  rmSync(root, { recursive: true });
}
