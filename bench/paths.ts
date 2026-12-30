/** How long the search for a path of up to 20 links takes where it is hardest, with the engine alone. */
import { Engine } from "../engine/index.ts";
import { openPolicy } from "../engine/fixture.ts";
import { load } from "../engine/load.ts";
import { linked, random } from "./synthetic.ts";

type Pairs = Generator<[number, number]>;
const next = random(7), some = (count: number) => Math.floor(next() * count);

/** Two halves with many links inside and none between them. */
function* halves(size: number, links: number): Pairs {
  for (let i = 0; i < links; i++) yield [i % 2 * size + some(size), i % 2 * size + some(size)];
}
/** One record, then 19 layers in which each record is linked to all of the next, then one record. */
function* layers(width: number): Pairs {
  const at = (layer: number, i: number) => 1 + layer * width + i;
  for (let i = 0; i < width; i++) yield* [[0, at(0, i)], [at(18, i), at(19, 0)]] as [number, number][];
  for (let layer = 0; layer < 18; layer++) for (let i = 0; i < width; i++) for (let j = 0; j < width; j++) yield [at(layer, i), at(layer + 1, j)];
}
/** Ten hubs in a row, each with thousands of neighbours of its own. */
function* hubs(neighbours: number): Pairs {
  for (let hub = 0; hub < 10; hub++) {
    if (hub) yield [hub - 1, hub];
    for (let i = 0; i < neighbours; i++) yield [hub, 10 + hub * neighbours + i];
  }
}

const cases: [title: string, records: number, pairs: Pairs, from: number, to: number][] = [
  ["No path between two halves of 250,000 records", 500_000, halves(250_000, 1_000_000), 5, 250_005],
  ["20 links through layers of 300, all joined", 2 + 19 * 300, layers(300), 0, 1 + 19 * 300],
  ["11 links along ten hubs of 50,000 neighbours", 10 + 10 * 50_000, hubs(50_000), 10, 9 + 10 * 50_000],
];
for (const [title, records, pairs, from, to] of cases) {
  const engine = new Engine(load(linked(records, pairs), openPolicy), "bench");
  const id = (n: number) => "e" + String(n).padStart(7, "0");
  const times: number[] = [];
  let answer = "";
  for (let i = 0; i < 20; i++) {
    const start = performance.now();
    const reply = engine.answer({ v: 1, op: "path", input: { from: id(from), to: id(to), hops: 20 } });
    times.push(performance.now() - start);
    const { paths = [] } = (reply.data ?? {}) as { paths?: unknown[][] };
    answer = reply.reason === "budget" ? "stopped" : `${paths.length} paths${paths.length ? ` of ${paths[0].length} links` : ""}${reply.truncated ? " and more" : ""}`;
  }
  times.sort((a, b) => a - b);
  console.log(`${title.padEnd(48)} half within ${times[10].toFixed(0).padStart(3)} ms, 95% within ${times[18].toFixed(0).padStart(3)} ms   ${answer}`);
}
