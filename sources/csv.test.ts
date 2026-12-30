import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importCsv } from "./csv.ts";
import { Export } from "./export.ts";

const folder = mkdtempSync(join(tmpdir(), "procyon-csv-"));
afterAll(() => rmSync(folder, { recursive: true }));

/** Imports files given by name and content. Returns every statement in short: subject, predicate, object. */
async function read(files: Record<string, string>) {
  let text = "";
  const paths = Object.entries(files).map(([name, content]) => {
    writeFileSync(join(folder, name), content);
    return join(folder, name);
  });
  const to = new Export("https://example.org/lab/", lines => { text += lines; });
  const summary = await importCsv(paths, () => to);
  const short = (term: string) => term.replace(/<[^>]*[#/]([^>#/]+)>/g, "$1");
  return { summary, lines: text.trim().split("\n").map(line => short(line.replace(/ \.$/, ""))) };
}

test("files become classes, and columns that name rows of another file become links", async () => {
  const { summary, lines } = await read({
    "markers.csv": "id,name,gene\r\n1,CD3,CD3E\r\n2,CD4,CD4\r\n",
    "cell_types.csv": "cell_type_id;name;markers;size;added on\nCT-1;T cell;CD3;7.5;2026-12-30\nCT-2;Helper T cell;CD3|CD4;8;2026-12-31\n",
    "samples.csv": 'sample,cell type,replicates\n"S ""1""",Helper T cell,2\nS2,t cell,1\nS3,unknown cell,1\n',
  });
  for (const line of ['cell_types label "Cell types"', "cell_types_markers range markers", 'cell_types-CT-1 identifier "CT-1"', 'cell_types-CT-1 label "T cell"',
    "cell_types-CT-2 cell_types_markers markers-1", "cell_types-CT-2 cell_types_markers markers-2", 'cell_types-CT-1 cell_types_size "7.5"^^decimal',
    'cell_types-CT-1 cell_types_added_on "2026-12-30"^^date', "samples-S2 samples_cell_type cell_types-CT-1", 'markers-1 markers_gene "CD3E"']) expect(lines).toContain(line);
  expect(lines.some(line => line.startsWith("samples-S%20%221%22 label"))).toBe(true);
  // Two replicates aren't the second row of anything.
  expect(lines).toContain('samples-S2 samples_replicates "1"^^integer');
  expect(summary).toEqual({ classes: 3, records: 7, links: 5, leftOut: new Map([["links to rows that aren't in the files", 1]]) });
});

test("rows without a key or a name still become records, and nothing loses its form", async () => {
  const { lines } = await read({ "readings.tsv": "value\tlabel code\n007\ta\n007\tb\n" });
  expect(lines).toContain('readings-1 readings_value "007"');
  expect(lines).toContain('readings-1 label "a"');
});

test("a table that can't be read says where, and quotes nothing", async () => {
  for (const [content, message] of [["", "needs a first row"], ["a,b\n", "needs a first row"], ["a,a\n1,2\n", "two columns"], ["a\ncanary,2\n", "row 2 has more cells"], ['a\n"canary\n', "never closed"]]) {
    const failed = await read({ "bad.csv": content }).then(() => "", (error: Error) => error.message);
    expect(failed).toStartWith("bad.csv: ");
    expect(failed).toContain(message);
    expect(failed).not.toContain("canary");
  }
});
