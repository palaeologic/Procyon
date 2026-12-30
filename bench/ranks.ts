/** Compares two samples of times, for questions that must not take a different time. */

/** How far apart they are, by the rank-sum test. Beyond 3 is unlikely to be chance. */
export function distance(one: number[], other: number[]): number {
  const all = [...one.map(value => ({ value, first: true })), ...other.map(value => ({ value, first: false }))].sort((x, y) => x.value - y.value);
  const sum = all.reduce((total, { first }, i) => first ? total + i + 1 : total, 0);
  const [n, m] = [one.length, other.length];
  return (sum - n * (n + m + 1) / 2) / Math.sqrt(n * m * (n + m + 1) / 12);
}
export const middle = (values: number[]) => [...values].sort((x, y) => x - y)[values.length >> 1];

/** Asks both kinds of question in random order, one at a time, and prints a line about them. */
export async function compare(title: string, rounds: number, one: () => Promise<unknown>, other: () => Promise<unknown>) {
  const times: [number[], number[]] = [[], []];
  for (let i = -200; i < rounds * 2; i++) {
    const side = Math.random() < 0.5 ? 0 : 1, start = performance.now();
    await (side ? other() : one());
    if (i >= 0) times[side].push(performance.now() - start);
  }
  const apart = distance(...times);
  console.log(`${title.padEnd(27)} ${middle(times[0]).toFixed(3).padStart(8)}  ${middle(times[1]).toFixed(3).padStart(10)}                  ${apart.toFixed(1).padStart(8)}  ${Math.abs(apart) > 3 ? "different" : "no difference found"}`);
}
export const HEAD = "Question                      hidden    invented   (median, ms)   distance";
