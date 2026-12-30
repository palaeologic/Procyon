/**
 * Asks a live database and a release of the same data the same questions. Wherever both promise
 * the same, the answers have to be the same.
 */
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UNCOUNTED, type Condition, type Grouping, type Hop, type Inputs, type Item, type Op, type Outputs, type Reply } from "../../contract/explorer.ts";
import type { Policy } from "../../contract/release.ts";
import { Engine } from "../../engine/index.ts";
import { load } from "../../engine/load.ts";
import { readable } from "../../engine/readable.ts";
import { Stopped } from "../../engine/run.ts";
import { ReleaseDirectory, Unusable } from "../../server/releases.ts";
import { gather } from "../index.ts";
import type { Database } from "./connect.ts";
import { awkward, clean, KINDS, lab, make, nested, survey, type Made } from "./fixture.ts";
import { guess } from "./guess.ts";
import { LiveEngine } from "./live.ts";
import { bind, type Mapping } from "./mapping.ts";
import { sql } from "./statement.ts";
import { readStructure } from "./structure.ts";

const policy = (...patterns: string[]): Policy => ({ v: 1, prohibited: { predicates: [], patterns } });
const quiet = [spyOn(console, "log"), spyOn(console, "error")].map(spy => spy.mockImplementation(() => {}));
afterAll(async () => { quiet.forEach(spy => spy.mockRestore()); await clean(); });

async function engineOf(databases: Database[], { rules = policy(), most, change = () => {} }: { rules?: Policy; most?: number; change?: (mapping: Mapping) => void } = {}) {
  const structures = new Map(await Promise.all(databases.map(async one => [one.id, await readStructure(one)] as const)));
  const { mapping } = guess([...structures].map(([id, structure]) => ({ id, structure })));
  change(mapping);
  const model = bind(mapping, structures);
  const some = (...ids: string[]) => new LiveEngine(databases.filter(({ id }) => ids.includes(id)).map(database => ({ id: database.id, origin: `Origin of ${database.id}`, database, unicode: true })), model, rules, "secret", most);
  return { engine: some(...databases.map(({ id }) => id)), some, mapping };
}
async function ask<K extends Op>(engine: LiveEngine, op: K, input: Inputs[K], signal = AbortSignal.timeout(10_000)): Promise<Reply<K>> {
  return await engine.answer({ v: 1, op, input }, signal) as Reply<K>;
}
const labels = (items: { label: string }[] = []) => items.map(({ label }) => label);

/** The same databases as a release, made by the steps that a person would take. */
async function released(addresses: string[], mapping: Mapping): Promise<Engine> {
  const folder = mkdtempSync(join(tmpdir(), "procyon-live-"));
  try {
    writeFileSync(join(folder, "mapping.json"), JSON.stringify(mapping));
    const file = await gather([...addresses, "--mapping", join(folder, "mapping.json")], join(folder, "data.nt"));
    const python = existsSync(".venv/bin/python") ? ".venv/bin/python" : "python3";
    const { exitCode, stderr } = Bun.spawnSync([python, "-m", "release", "draft", ...file, "--into", join(folder, "sources"), "--to", join(folder, "releases")]);
    if (exitCode) throw new Error(stderr.toString());
    const directory = new ReleaseDirectory(join(folder, "releases"), () => {});
    const { graphs } = await directory.live();
    const entries = readable({ graphs }, graphs.map(({ id }) => id));
    return new Engine(load(await Promise.all(entries.map(async entry => ({ entry, file: await Bun.file(directory.file(entry.sha256)).json() }))), policy()), "secret");
  } finally {
    rmSync(folder, { recursive: true });
  }
}

/** What an answer says, without what only one of the two can have: versions, and graphs by another name. */
function said({ data, returned, total, complete, truncated, reason }: Reply): unknown {
  return JSON.parse(JSON.stringify({ data, returned, total, complete, truncated, reason }), (key, value: unknown) =>
    key === "graph" ? "" : key === "id" && typeof value === "string" ? value.replace(/^[^/]*\//, "") : key === "also" ? undefined : value) as unknown;
}

const reference = `
  CREATE TABLE gene (symbol varchar(20) NOT NULL PRIMARY KEY, title varchar(80) NOT NULL);
  INSERT INTO gene VALUES ('CD4', 'CD4 molecule'), ('CD8A', 'CD8 subunit alpha'), ('NCAM1', 'neural cell adhesion molecule 1');
  CREATE TABLE study (id integer PRIMARY KEY, name text NOT NULL, gene text);
  INSERT INTO study VALUES (1, 'CD4 study', 'CD4'), (2, 'Second study', 'CD4'), (3, 'Third study', NULL), (4, 'NCAM study', 'NCAM1');`;
/** Links into the other database and back, straight and through a table, to one record and to several. */
const signature = "CREATE TABLE lab_signature (celltype_id bigint NOT NULL, gene varchar(20) NULL); INSERT INTO lab_signature VALUES (1, 'CD4'), (1, 'CD4'), (1, 'NCAM1'), (2, 'CD8A'), (3, 'GONE'), (4, NULL);";
const crossing = ({ links }: Mapping) => {
  const through = { table: "lab_signature", from: ["celltype_id"], to: ["gene"] };
  links.push({ id: "Marker_gene", label: "Gene", from: "Marker", to: "Gene", columns: ["gene_symbol"] },
    { id: "Marker_study", label: "Studied in", from: "Marker", to: "Study", columns: ["gene_symbol"], toColumns: ["gene"] },
    { id: "Study_marker", label: "About", from: "Study", to: "Marker", columns: ["gene"], toColumns: ["gene_symbol"] },
    { id: "CellType_gene", label: "Signature", from: "CellType", to: "Gene", through },
    { id: "CellType_study", label: "Signature studied in", from: "CellType", to: "Study", toColumns: ["gene"], through });
};

describe.each(KINDS)("a live %s database", kind => {
  describe.each([
    ["a lab", () => Promise.all([make(kind, "live_lab", lab(kind))])],
    ["an awkward one", () => Promise.all([make(kind, "live_awkward", awkward(kind))])],
    ["one with classes within classes", () => Promise.all([make(kind, "live_nested", nested(kind))])],
    ["a survey of places", () => Promise.all([make(kind, "live_survey", survey(kind))])],
    ["a lab, linked to a file", () => Promise.all([make(kind, "live_own", lab(kind) + signature), make("sqlite", "reference", reference)])],
  ] as const)("that is %s", (_, create) => {
    let live: LiveEngine, copy: Engine, made: Made[], everything: Item[];
    const change = (mapping: Mapping) => { if (made.length > 1) crossing(mapping); };
    /** Links that lead from a class to others in its own database. */
    const ways = (type: string): Hop[] => (copy.answer({ v: 1, op: "schema", input: {} }).data as Reply<"schema">["data"] & {}).relationships
      .filter(({ literal, from, to, item }) => !literal && from[0] === type && !(made.length > 1 && /_(gene|study)$/.test(item.id)) && to.length).map(({ item }) => ({ predicate: item.id, direction: "out" }));
    beforeAll(async () => {
      made = await create();
      const { engine, mapping } = await engineOf(made.map(({ connection }) => connection), { change });
      live = engine;
      copy = await released(made.map(({ address }) => address), mapping);
      everything = (copy.answer({ v: 1, op: "search", input: { text: "", category: "entity", limit: 500 } }) as Reply<"search">).data!.items;
    }, 60_000);
    const same = async <K extends Op>(op: K, input: Inputs[K]) => {
      const answer = copy.answer({ v: 1, op, input }) as Reply<K>;
      expect({ input, ...said(await ask(live, op, input)) as object }).toEqual({ input, ...said(answer) as object });
      return answer.data;
    };

    test("says the same of every record and its links as a release of it", async () => {
      expect(everything.length).toBeGreaterThan(30);
      for (const { id } of everything) {
        await same("describe", { id, limit: 100 });
        for (const { predicate, direction } of (await same("relationshipCounts", { id, limit: 100 }))!.groups) {
          for (const limit of [2, 500]) await same("expand", { id, predicate: predicate.id, direction, limit });
        }
      }
    }, 60_000);

    test("finds the same, in the same order, whatever is searched for", async () => {
      const { classes } = copy.answer({ v: 1, op: "schema", input: {} }).data as Reply<"schema">["data"] & {};
      for (const text of ["", "cd4", "CD", "anti-cd4 (2)", "Experiment 1", "sample", "hd-00", "AB-004", "Antibody-4", "4", "ÉMILE", "emile-x", "emile—x", "thing", "thing 1", "größe", "plate p", "reading p 2",
        "dash", "C57BL/6", "long", "staining 12", "nothing like it", "%", "_", "!", "'; DROP TABLE lab_marker; --", "\\"]) {
        await same("search", { text, category: "entity", limit: 500 });
        await same("search", { text, category: "class", limit: 500 });
        for (const { item } of classes) await same("search", { text, type: item.id, limit: 7 });
      }
      await same("search", { text: "a", origin: "Nowhere", category: "entity" });
      await same("search", { text: "a", type: "Nonsense" });
    }, 60_000);

    test("answers the same to questions with conditions", async () => {
      const { classes, relationships } = copy.answer({ v: 1, op: "schema", input: {} }).data as Reply<"schema">["data"] & {};
      const own = relationships.filter(({ item }) => !/^(rdf|rdfs|skos|owl)_/.test(item.id));
      for (const { item: { id: type } } of classes) {
        const every: Condition[] = own.flatMap(({ item: { id: predicate }, literal }): Condition[] => literal
          ? [{ predicate, test: "present" }, { predicate, test: "absent" }, ...["EX-24", "true", "2026-04-04", "LYMPHOID", "519"].map(value => ({ predicate, test: "is", value }) as const), ...["a", "2026-04", "1"].map(value => ({ predicate, test: "contains", value }) as const)]
          : (["out", "in"] as const).flatMap((direction): Condition[] => [{ predicate, direction }, { predicate, direction, count: 2 }, { predicate, direction, count: "none" }, { predicate, direction, item: everything[5].id },
            { predicate, direction, type: classes[1].item.id }, { predicate, direction, where: [{ predicate, direction: "out" }] }, { predicate, direction, count: "none", where: [{ predicate, direction: "in", count: 2 }] }]));
        for (const condition of every) await same("pattern", { type, where: [condition], limit: 500 });
        await same("pattern", { type, where: every.filter((_, i) => i % 17 === 0).slice(0, 4), limit: 500 });
      }
      for (const { item: { id: predicate }, from: [type] } of own.filter(({ item }) => /added_on|price|volume|wavelength|dilution|collected_at|started_on|height|amount$|taken_on/.test(item.id))) {
        for (const [test, value] of [["from", "100"], ["to", "100"], ["from", "2.5"], ["to", "2026-04-04"], ["from", "2026-04-04T03:15"], ["to", "2026-06"], ["from", "nonsense"], ["is", "2.75"]] as const) {
          await same("pattern", { type, where: [{ predicate, test, value }], limit: 500 });
        }
      }
    }, 60_000);

    test("counts and adds up the same, in the same groups, and names the same records behind each", async () => {
      const { classes, relationships } = copy.answer({ v: 1, op: "schema", input: {} }).data as Reply<"schema">["data"] & {};
      const links = relationships.filter(({ literal, item }) => !literal && !/^(rdf|rdfs|skos|owl)_/.test(item.id)), values = relationships.filter(({ literal }) => literal);
      /** Every way to go on from a class, and what is there. */
      const ways = (type: string): { hop: Hop; to: string }[] => links.flatMap(({ item: { id: predicate }, from: [from], to: [to] }) =>
        [...from === type ? [{ hop: { predicate, direction: "out" }, to } as const] : [], ...to === type ? [{ hop: { predicate, direction: "in" }, to: from } as const] : []]);
      const groupings = (type: string, along: Hop[]): Grouping[] => [{ by: "class", along }, ...along.length ? [{ by: "record", along } as const] : [],
        ...values.filter(({ from }) => from[0] === type).flatMap(({ item: { id: predicate }, holds }): Grouping[] => [{ by: "value", along, predicate }, ...holds === "dates" ? (["year", "month"] as const).map(per => ({ by: "value", along, predicate, per }) as const) : []])];
      let asked = 0, refused = 0;
      const compare = async (input: Inputs["totals"], behind: boolean) => {
        const answer = copy.answer({ v: 1, op: "totals", input }) as Reply<"totals">, own = await ask(live, "totals", input);
        asked++;
        // Records of another database can't be groups. That is said, and never left out.
        if (own.reason === "unsupported" && made.length > 1) return void refused++;
        expect({ input, ...said(own) as object }).toEqual({ input, ...said(answer) as object });
        for (const { key } of behind ? answer.data!.rows : []) {
          await same("pattern", { type: input.type, where: input.where, limit: 500, within: { by: input.by, key: key.map(one => "item" in one ? { item: one.item.id } : one), of: input.of } });
        }
      };
      for (const { item: { id: type } } of classes) {
        const near = groupings(type, []), one = ways(type).flatMap(({ hop, to }) => groupings(to, [hop]));
        const two = ways(type).flatMap(({ hop, to }) => ways(to).flatMap(next => groupings(next.to, [hop, next.hop])));
        const every = [...near, ...one, ...two].map(by => [by]);
        const pairs = every.flatMap(([by], i) => every.length < 2 ? [] : [[by, every[(i * 7 + 3) % every.length][0]], [every[(i * 5 + 1) % every.length][0], by]]);
        await compare({ type, where: [], by: [], limit: 500 }, false);
        for (const { item: { id: of } } of values) await compare({ type, where: [], by: [], of, limit: 500 }, false);
        for (const [i, by] of [...every, ...pairs].entries()) {
          const of = i % 3 ? values[i % values.length].item.id : undefined, order = (["records", "sum", "average", "smallest", "largest", undefined] as const)[i % 6];
          await compare({ type, where: [], by, limit: 500, down: i % 2 > 0, ...of ? { of, order } : {}, ...i % 5 === 1 ? { keep: { measure: "records", test: "from", value: "2" } } : {} }, i % 4 === 0);
        }
        await compare({ type, where: [{ predicate: values[0].item.id, test: "present" }], by: [{ by: "class" }], limit: 500 }, true);
      }
      expect(asked).toBeGreaterThan(100);
      expect(refused > 0).toBe(made.length > 1);
    }, 120_000);

    test("finds the same places, and the same records at each", async () => {
      const { classes, places } = copy.answer({ v: 1, op: "schema", input: {} }).data as Reply<"schema">["data"] & {};
      for (const { item: { id: type } } of classes) {
        const found = await same("places", { type, where: [], limit: 500 });
        expect(found!.places.length > 0).toBe(!!places && /^(Site|Harbour|Depot|Tube)$/.test(type));
        for (const { latitude, longitude } of found!.places) await same("pattern", { type, where: [], at: { latitude, longitude }, limit: 500 });
        await same("pattern", { type, where: [], at: { latitude: 1, longitude: 2 } });
      }
      await same("places", { ids: everything.slice(0, 500).map(({ id }) => id), limit: 500 });
      await same("places", { ids: [everything[0].id] });
      await same("places", { ids: ["Nonsense-1"] });

      // The database puts many records together itself. Only the first by name can be another one, because it has an order of its own.
      const { engine: ordered } = await engineOf(made.map(({ connection }) => connection), { most: 2, change });
      const plain = ({ places, ...counts }: Outputs["places"]) => ({ ...counts, places: places.map(({ latitude, longitude, count, linked, owners, by }) => [latitude, longitude, count, linked, owners, ...by.map(({ id }) => id).sort()]).sort() });
      for (const { item: { id: type } } of classes) {
        const many = (await ask(ordered, "places", { type, where: [], limit: 500 })).data!;
        expect({ type, ...plain(many) }).toEqual({ type, ...plain((copy.answer({ v: 1, op: "places", input: { type, where: [], limit: 500 } }) as Reply<"places">).data!) });
        for (const { latitude, longitude, first } of many.places) expect((await ask(ordered, "pattern", { type, where: [], at: { latitude, longitude }, limit: 500 })).data!.matches.map(({ item }) => item.id)).toContain(first.id);
      }
    }, 60_000);

    test("gives numbers and places in pages that belong together", async () => {
      const { classes } = copy.answer({ v: 1, op: "schema", input: {} }).data as Reply<"schema">["data"] & {};
      const pages = async <K extends "totals" | "places">(op: K, input: Inputs[K]) => {
        const rows: unknown[] = [], listed = ({ data }: Reply<K>) => (data as { rows?: unknown[]; places?: unknown[] }).rows ?? (data as { places: unknown[] }).places;
        for (let cursor: string | undefined, more = true; more;) {
          const reply = await ask(live, op, { ...input, limit: 2, cursor });
          rows.push(...listed(reply));
          expect(reply.total).toBe((copy.answer({ v: 1, op, input }) as Reply).total!);
          more = !reply.complete;
          cursor = reply.next;
        }
        expect(rows).toEqual(listed(await ask(live, op, { ...input, limit: 500 })));
      };
      for (const { item: { id: type } } of classes) {
        await pages("totals", { type, where: [], by: [{ by: "class" }] });
        await pages("places", { type, where: [] });
      }
      const [{ item: { id: type } }] = classes, own = ways(type)[0];
      if (own) await pages("totals", { type, where: [], by: [{ by: "record", along: [own] }] });
    });

    test("connects two records in the same way", async () => {
      for (let i = 0; i < everything.length; i += 5) {
        for (const j of [1, 7, 40, 90]) for (const hops of [1, 3, 4]) if (everything[i + j]) await same("path", { from: everything[i].id, to: everything[i + j].id, hops });
      }
      await same("path", { from: everything[0].id, to: everything[5].id, hops: 4, kind: "Calculated" });
      await same("path", { from: everything[0].id, to: "Nonsense-1", hops: 4 });
    }, 60_000);

    test("has the same definitions and numbers", async () => {
      const data = [copy.answer({ v: 1, op: "catalog", input: {} }), await ask(live, "catalog", {})] as [Reply<"catalog">, Reply<"catalog">];
      const [before, now] = data.map(reply => reply.data!);
      expect(now.types.map(({ item, count }) => [item.id, count])).toEqual(before.types.map(({ item, count }) => [item.id, count]));
      const contents = ({ entries }: Reply<"catalog">["data"] & {}) => entries.filter(({ graph }) => graph.role === "records").flatMap(({ contents }) => contents.map(({ item, count }) => `${item.id} ${count}`)).sort();
      expect(contents(now)).toEqual(contents(before));
      const schemas = [copy.answer({ v: 1, op: "schema", input: {} }) as Reply<"schema">, await ask(live, "schema", {})].map(reply => reply.data!);
      const terms = schemas.map(({ classes, relationships }) => [...classes.map(({ item, records, broader }) => [item.id, records, broader]),
        ...relationships.filter(({ item }) => !/^(rdf|rdfs|skos|owl)_/.test(item.id)).map(({ item, links, from, to, literal, holds }) => [item.id, links, from, to, literal, holds])]);
      expect(terms[1]).toEqual(terms[0]);
      expect(schemas[1].places).toBe(schemas[0].places!);
      for (const [id] of terms[0]) await same("definitions", { id: id as string, limit: 100 });
    });

    test("gives every record once when the database has to keep the order", async () => {
      const ordered = (await engineOf(made.map(({ connection }) => connection), { most: 2, change })).engine;
      const pages = async (input: Inputs["search"]) => {
        const found: Item[] = [];
        for (let cursor: string | undefined, more = true; more;) {
          const reply = await ask(ordered, "search", { ...input, cursor });
          expect(reply.total).toBe((copy.answer({ v: 1, op: "search", input }) as Reply).total!);
          found.push(...reply.data!.items);
          more = !reply.complete;
          cursor = reply.next;
        }
        return found;
      };
      const all = (input: Inputs["search"]) => (copy.answer({ v: 1, op: "search", input: { ...input, limit: 500 } }) as Reply<"search">).data!.items;
      const ids = (items: Item[]) => items.map(({ id }) => id).sort();
      for (const text of ["", "a", "cd", "e", "1", "thing", "plate p"]) for (const limit of [1, 6]) expect(ids(await pages({ text, category: "entity", limit }))).toEqual(ids(all({ text, category: "entity" })));
      for (const { type } of all({ text: "", category: "entity" }).filter((one, i, every) => every.findIndex(({ type }) => type === one.type) === i)) {
        expect(ids(await pages({ text: "", type, limit: 3 }))).toEqual(ids(all({ text: "", type })));
      }
    }, 60_000);
  });

  test("shows what is there now, and never goes on behind something that has changed", async () => {
    const { connection, change } = await make(kind, "live_now", "CREATE TABLE box (id integer NOT NULL PRIMARY KEY, name varchar(40) NOT NULL); INSERT INTO box VALUES (1, 'Box 1'), (2, 'Box 2'), (3, 'Box 3'), (4, 'Box 4');");
    for (const most of [undefined, 1]) {
      await change("UPDATE box SET name = 'Box 1' WHERE id = 1; DELETE FROM box WHERE id > 4;");
      const { engine } = await engineOf([connection], { most });
      const input = { text: "box", category: "entity", limit: 2 } as const;
      const first = await ask(engine, "search", input), last = await ask(engine, "search", { ...input, limit: 1 });
      expect(labels(first.data!.items)).toEqual(["Box 1", "Box 2"]);
      await change("INSERT INTO box VALUES (5, 'Box 1a'); UPDATE box SET name = 'Crate' WHERE id = 1;");
      expect(labels((await ask(engine, "search", { ...input, cursor: first.next })).data!.items)).toEqual(["Box 3", "Box 4"]);
      expect((await ask(engine, "search", { ...input, cursor: last.next })).reason).toBe("expired");
      expect((await ask(engine, "search", { ...input, text: "", cursor: first.next })).reason).toBe("expired");
      expect((await ask(engine, "search", { ...input, cursor: first.next + "x" })).reason).toBe("expired");
      expect((await ask(engine, "describe", { id: "Box-1" })).data!.item.label).toBe("Crate");
    }
  });

  test("goes on in a list of numbers as it was, and starts anew with what is there now", async () => {
    const { connection, change } = await make(kind, "live_list", "CREATE TABLE cup (id integer NOT NULL PRIMARY KEY, colour varchar(20) NOT NULL); INSERT INTO cup VALUES (1, 'blue'), (2, 'green'), (3, 'red'), (4, 'red');");
    const { engine } = await engineOf([connection]);
    const input = { type: "Cup", where: [], by: [{ by: "value", predicate: "Cup_colour" }] as Grouping[], limit: 2 };
    const shown = ({ data, total }: Reply<"totals">) => [total, ...data!.rows.map(({ key: [key], totals }) => `${"value" in key && key.value} ${totals.records}`)];
    const first = await ask(engine, "totals", input);
    expect(shown(first)).toEqual([3, "blue 1", "green 1"]);
    await change("UPDATE cup SET colour = 'black' WHERE id < 4");
    expect(shown(await ask(engine, "totals", { ...input, cursor: first.next }))).toEqual([3, "red 2"]);
    expect(shown(await ask(engine, "totals", input))).toEqual([2, "black 3", "red 1"]);
  });

  test("follows a joining table also between classes that nothing else points at", async () => {
    const { connection } = await make(kind, "live_joined", `CREATE TABLE pen (id integer NOT NULL PRIMARY KEY, name varchar(40) NOT NULL); INSERT INTO pen VALUES (1, 'Blue'), (2, 'Red');
      CREATE TABLE cup (id integer NOT NULL PRIMARY KEY, name varchar(40) NOT NULL); INSERT INTO cup VALUES (1, 'Big'), (2, 'Small');
      CREATE TABLE pen_cups (pen_id integer NOT NULL, cup_id integer NOT NULL, FOREIGN KEY (pen_id) REFERENCES pen (id), FOREIGN KEY (cup_id) REFERENCES cup (id)); INSERT INTO pen_cups VALUES (1, 1), (1, 2), (2, 2), (2, 2);`);
    const { engine } = await engineOf([connection]);
    for (const [id, direction, count] of [["Pen-1", "out", 2], ["Pen-2", "out", 1], ["Cup-2", "in", 2]] as const) {
      expect((await ask(engine, "relationshipCounts", { id })).data!.groups).toMatchObject([{ direction, count }]);
      expect((await ask(engine, "expand", { id, predicate: "Pen_cups", direction })).total).toBe(count);
    }
    const { matches } = (await ask(engine, "pattern", { type: "Cup", where: [{ predicate: "Pen_cups", direction: "in", count: 2 }] })).data!;
    expect(matches).toMatchObject([{ item: { id: "Cup-2" }, counts: [2] }]);
  });

  test("never lets a prohibited text out, nor lets anyone find it", async () => {
    // FORBIDDEN-7 stands for something that no reader may see.
    const { connection } = await make(kind, "live_policy", `
      CREATE TABLE marker (id integer NOT NULL PRIMARY KEY, name varchar(40) NOT NULL, code varchar(40) NOT NULL UNIQUE, note varchar(80) NULL);
      INSERT INTO marker VALUES (1, 'Common', 'M1', 'a FORBIDDEN-7 note'), (2, 'FORBIDDEN-7', 'M2', NULL), (3, 'Zebra', 'FORBIDDEN-8', 'fine');
      CREATE TABLE stain (id integer NOT NULL PRIMARY KEY, day date NULL, marker_id integer NOT NULL, FOREIGN KEY (marker_id) REFERENCES marker (id)); INSERT INTO stain VALUES (1, '2026-01-01', 1), (2, '2026-01-02', 2);`);
    for (const most of [undefined, 1]) {
      const { engine } = await engineOf([connection], { rules: policy("FORBIDDEN-\\d"), most });
      const find = async (text: string) => (await ask(engine, "search", { text, category: "entity" })).data!.items.map(({ id }) => id).sort();
      // Neither the text, nor a part of it that would tell someone what it is.
      for (const text of ["FORBIDDEN-7", "forbidden", "forb", "BIDDEN-8"]) expect(await find(text)).toEqual([]);
      expect(await find("marker 2")).toEqual(["Marker-2"]);
      expect((await ask(engine, "search", { text: "", type: "Marker" })).total).toBe(3);
      const ask2 = async (where: Condition[], type = "Marker") => (await ask(engine, "pattern", { type, where })).data!.matches.map(({ item }) => item.id).sort();
      expect(await ask2([{ predicate: "Marker_note", test: "contains", value: "FORB" }])).toEqual([]);
      expect(await ask2([{ predicate: "Marker_note", test: "present" }])).toEqual(["Marker-3"]);
      expect(await ask2([{ predicate: "Marker_note", test: "absent" }])).toEqual(["Marker-1", "Marker-2"]);
      expect(await ask2([{ predicate: "Stain_marker", direction: "out", where: [{ predicate: "Marker_note", test: "contains", value: "note" }] }], "Stain")).toEqual([]);
      const { item, notes, attributes } = (await ask(engine, "describe", { id: "Marker-1" })).data!;
      expect([item.label, attributes, notes[0].text]).toEqual(["Common", [], "The policy of this server keeps one text of this record from being shown."]);
      // Nor by adding up, by a group or by what stands behind one.
      const count = async (by: Grouping[], of?: string) => (await ask(engine, "totals", { type: "Marker", where: [], by, of })).data!;
      expect(await count([{ by: "value", predicate: "Marker_note" }], "Marker_note")).toMatchObject({ whole: { records: 3, values: 0, missing: 2, unreadable: 1 }, rows: [{ key: [{ value: "fine" }] }, { key: [{ none: "missing" }], totals: { records: 2 } }] });
      expect((await ask(engine, "totals", { type: "Stain", where: [], by: [{ by: "record", along: [{ predicate: "Stain_marker", direction: "out" }] }] })).data!.rows.map(({ key: [one] }) => "item" in one && one.item.label)).toEqual(["Common", "Marker 2"]);
      const behind = async (value: string) => (await ask(engine, "pattern", { type: "Marker", where: [], within: { by: [{ by: "value", predicate: "Marker_note" }], key: [{ value }], of: "Marker_note" } })).data!.matches;
      expect(await behind("a FORBIDDEN-7 note")).toEqual([]);
      expect(await behind("fine")).toMatchObject([{ item: { id: "Marker-3" }, values: ["fine"] }]);
      const everything = await Promise.all([count([{ by: "class" }], "Marker_note"), ask(engine, "search", { text: "" }), ...[1, 2, 3].map(i => ask(engine, "describe", { id: `Marker-${i}` })), ask(engine, "expand", { id: "Stain-2", predicate: "Stain_marker", direction: "out" }),
        ask(engine, "path", { from: "Stain-1", to: "Marker-1", hops: 2 }), ask(engine, "relationshipCounts", { id: "Marker-2" })]);
      expect(JSON.stringify(everything)).not.toContain("FORBIDDEN");
      expect(JSON.stringify(everything[3])).toContain('"label":"Marker 2"');
    }
    // Its place in a long list doesn't tell what it begins with either.
    const { engine } = await engineOf([connection], { rules: policy("FORBIDDEN-\\d"), most: 1 });
    expect(labels((await ask(engine, "search", { text: "", type: "Marker" })).data!.items)).toEqual(["Common", "Zebra", "Marker 2"]);
  });

  test("ends a question in the database when time is up or nobody waits any more", async () => {
    const endless = { sqlite: "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i > 0) SELECT i AS id, 'x' AS name FROM n WHERE i < 0", postgres: "SELECT 1 AS id, 'x' AS name FROM pg_sleep(100)", mysql: "SELECT SLEEP(100) AS id, 'x' AS name" };
    const { connection } = await make(kind, "live_slow", `CREATE TABLE box (id integer NOT NULL PRIMARY KEY, name varchar(40) NOT NULL); INSERT INTO box VALUES (1, 'Box 1'); CREATE VIEW endless AS ${endless[kind]};`);
    const { engine } = await engineOf([connection], { change: ({ classes }) => { classes.push({ id: "Endless", label: "Endless", source: "live_slow", table: "endless", key: ["id"], name: "name", attributes: [] }); } });
    for (const reason of ["timeout", "cancelled"] as const) {
      const stop = new AbortController(), start = performance.now();
      setTimeout(() => stop.abort(new Stopped(reason)), 100);
      expect(await ask(engine, "search", { text: "x", type: "Endless" }, stop.signal)).toMatchObject({ reason, truncated: reason === "timeout", complete: false });
      expect(performance.now() - start).toBeLessThan(1000);
    }
    // Other questions go on as if nothing had happened, and nothing is left running.
    expect((await ask(engine, "describe", { id: "Box-1" })).data!.item.label).toBe("Box 1");
    if (kind === "postgres") expect(await connection.rows(sql`SELECT count(*) FROM pg_stat_activity WHERE query LIKE '%endless%' AND state = 'active' AND pid <> pg_backend_pid()`)).toEqual([["0"]]);
  });
});

describe("several databases", () => {
  let own: Made, other: Made;
  beforeAll(async () => { [own, other] = await Promise.all([make("sqlite", "own", lab("sqlite") + signature), make("sqlite", "reference", reference)]); });

  test("are searched together, and links lead from one to another", async () => {
    const { engine } = await engineOf([own.connection, other.connection], { change: crossing });
    expect(labels((await ask(engine, "search", { text: "cd4", category: "entity" })).data!.items)).toEqual(["CD4", "CD4 molecule", "CD4 study", "Anti-CD4 (2)", "Anti-CD4 (8)", "Anti-CD4 (14)", "Anti-CD4 (20)"]);
    expect((await ask(engine, "relationshipCounts", { id: "Marker-2" })).data!.groups.map(({ predicate, direction, count }) => [predicate.id, direction, count])).toEqual([
      ["Marker_gene", "out", 1], ["Marker_study", "out", 2], ["Study_marker", "in", 2], ["CellType_markers", "in", 1], ["Antibody_target", "in", 4]]);
    const { edges } = (await ask(engine, "expand", { id: "Marker-2", predicate: "Marker_study", direction: "out" })).data!;
    expect(edges.map(({ id, graph, object }) => [id, graph, (object as Item).graph])).toEqual([["own/Marker-2/Marker_study/Study-1", "own", "reference"], ["own/Marker-2/Marker_study/Study-2", "own", "reference"]]);
    expect((await ask(engine, "expand", { id: "Gene-CD4", predicate: "Marker_gene", direction: "in" })).data!.edges.map(({ subject }) => subject.id)).toEqual(["Marker-2"]);
    const { paths } = (await ask(engine, "path", { from: "Study-2", to: "CellType-2", hops: 4 })).data!;
    expect(paths.map(steps => steps.map(({ id }) => id))).toEqual([
      ["own/Marker-2/Marker_study/Study-2", "own/CellType-2/CellType_markers/Marker-2"], ["own/CellType-1/CellType_study/Study-2", "own/CellType-2/CellType_parent/CellType-1"]]);
  });

  test("answer questions about the links between them, unless too many values would have to travel", async () => {
    const rows = (columns: string) => `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 12000) SELECT ${columns} FROM n`;
    const [genes, probes] = await Promise.all([
      make("sqlite", "genes", `CREATE TABLE gene (symbol text NOT NULL PRIMARY KEY, title text NOT NULL); INSERT INTO gene ${rows("'G' || i, 'Gene ' || i")};`),
      make("sqlite", "probes", `CREATE TABLE probe (id integer PRIMARY KEY, name text NOT NULL, gene text); INSERT INTO probe ${rows("i, 'Probe ' || i, 'G' || i")};
        CREATE TABLE panel (id integer PRIMARY KEY, name text NOT NULL, gene text); INSERT INTO panel VALUES (1, 'First', 'G1'), (2, 'Second', 'G12000'), (3, 'Third', 'GONE'), (4, 'Fourth', NULL);`),
    ]);
    const { engine } = await engineOf([genes.connection, probes.connection], { change: ({ links }) => {
      for (const from of ["Probe", "Panel"]) links.push({ id: `${from}_gene`, label: "Gene", from, to: "Gene", columns: ["gene"] });
    } });
    const found = async (type: string, condition: object) => await ask(engine, "pattern", { type, where: [{ predicate: `${type}_gene`, direction: "out", ...condition }] });
    expect(labels((await found("Panel", {})).data!.matches.map(({ item }) => item))).toEqual(["First", "Second"]);
    expect(labels((await found("Panel", { count: "none" })).data!.matches.map(({ item }) => item))).toEqual(["Fourth", "Third"]);
    expect((await found("Probe", { item: "Gene-G5" })).data!.matches).toMatchObject([{ item: { id: "Probe-5" }, counts: [1] }]);
    expect(await found("Probe", {})).toMatchObject({ reason: "budget", graphs: [{ id: "genes" }, { id: "probes" }] });
    expect((await ask(engine, "schema", {})).data!.relationships.filter(({ literal }) => !literal).map(({ item, links }) => [item.id, links])).toEqual([["Panel_gene", 2], ["Probe_gene", UNCOUNTED]]);
  });

  test("leave no trace for someone who may not see one of them", async () => {
    const { some } = await engineOf([own.connection, other.connection], { change: crossing });
    const { engine: without } = await engineOf([own.connection]);
    const requests = (id: string): [Op, object][] => [
      ["catalog", {}], ["schema", {}], ["search", { text: "" }], ["search", { text: id }], ["search", { text: "", type: id }], ["search", { text: "", origin: id }], ["describe", { id }], ["relationshipCounts", { id }], ["definitions", { id }],
      ["relationshipCounts", { id: "Marker-2" }], ["relationshipCounts", { id: "Marker-2", type: id }], ["expand", { id: "Marker-2", predicate: id, direction: "out" }], ["expand", { id: "Marker-2", predicate: "CellType_markers", direction: "in", type: id }],
      ["path", { from: "Marker-2", to: id, hops: 4 }], ["pattern", { type: id, where: [] }], ["pattern", { type: "Marker", where: [{ predicate: id, direction: "out" }] }], ["pattern", { type: "Marker", where: [{ predicate: "CellType_markers", direction: "in", item: id }] }],
      ["changes", { id }], ["explain", { id: `reference/x/y/${id}` }], ["totals", { type: id, where: [], by: [] }], ["totals", { type: "Marker", where: [], by: [], of: id }],
      ["totals", { type: "Marker", where: [], by: [{ by: "record", along: [{ predicate: id, direction: "out" }] }] }], ["totals", { type: "Marker", where: [], by: [{ by: "class" }] }], ["places", { ids: ["Marker-2", id] }], ["places", { type: "Marker", where: [] }],
      ["pattern", { type: "Marker", where: [], within: { by: [{ by: "class" }], key: [{ item: id }] } }], ["pattern", { type: "Marker", where: [], within: { by: [], key: [], of: id } }],
    ];
    const answer = async (engine: LiveEngine, [op, input]: [Op, object]) => JSON.stringify(await engine.answer({ v: 1, op, input }, AbortSignal.timeout(5000))).replaceAll(/"sourceAt":"[^"]*"/g, "");
    const reader = some("own");
    for (const hidden of ["Gene-CD4", "Study-1", "Gene", "Marker_gene", "Marker_study", "Origin of reference", "reference"]) {
      for (const [i, request] of requests(hidden).entries()) {
        const said = await answer(reader, request);
        // The same as for something that never was, and the same as if the other database weren't there.
        expect(said).toBe(await answer(reader, requests(hidden.replace(/^\w{3}/, "Zzz"))[i]));
        expect(said).toBe(await answer(without, request));
      }
    }
    for (const request of requests("Marker-2")) expect(await answer(reader, request)).not.toMatch(/reference|Gene-|Study|NCAM1 mol|adhesion/);
  });

  test("still answer when one of them doesn't, and say which one", async () => {
    const away: Database = { ...other.connection, id: "reference", kind: "sqlite", rows: () => Promise.reject(new Unusable("reference: away")), moment: () => Promise.reject(new Error()), close: () => Promise.resolve() };
    const slow: Database = { ...away, rows: (_, signal) => new Promise((_, reject) => signal!.addEventListener("abort", () => reject(signal!.reason as Error))) };
    const { mapping } = await engineOf([own.connection, other.connection], { change: crossing });
    const structures = new Map([["own", await readStructure(own.connection)], ["reference", await readStructure(other.connection)]]);
    for (const [database, reason] of [[away, "unavailable"], [slow, "timeout"]] as const) {
      const engine = new LiveEngine([own.connection, database].map(one => ({ id: one.id, origin: one.id, database: one, unicode: true })), bind(mapping, structures), policy(), "secret");
      const start = performance.now();
      const found = await ask(engine, "search", { text: "cd4", category: "entity" }, stopAfter(2700));
      expect(performance.now() - start).toBeLessThan(2900);
      expect(found).toMatchObject({ complete: false, reason: "unavailable", graphs: [{ id: "own" }, { id: "reference", missing: true }] });
      expect(found.graphs[0].missing).toBeUndefined();
      expect(found.total).toBeUndefined();
      expect(labels(found.data!.items)).toContain("Anti-CD4 (2)");
      expect((await ask(engine, "describe", { id: "Gene-CD4" }, stopAfter(300))).reason).toBe(reason);
      // Without the other database nobody knows which markers have no gene there.
      expect(await ask(engine, "pattern", { type: "Marker", where: [{ predicate: "Marker_gene", direction: "out", count: "none" }] }, stopAfter(300))).toMatchObject({ reason, complete: false });
      expect((await ask(engine, "describe", { id: "Marker-2" }, stopAfter(300))).complete).toBe(true);
    }
  }, 20_000);
  const stopAfter = (milliseconds: number) => {
    const stop = new AbortController();
    setTimeout(() => stop.abort(new Stopped("timeout")), milliseconds);
    return stop.signal;
  };
});

test("numbers from before a database went away don't hide that it is away", async () => {
  const { connection } = await make("sqlite", "flaky", lab("sqlite"));
  let isAway = false;
  const flaky: Database = { id: "flaky", kind: "sqlite", moment: work => connection.moment(work), close: () => connection.close(), rows: (statement, signal) => isAway ? Promise.reject(new Unusable("flaky: away")) : connection.rows(statement, signal) };
  const { engine } = await engineOf([flaky]);
  expect(await ask(engine, "catalog", {})).toMatchObject({ complete: true, graphs: [{ id: "flaky" }] });
  isAway = true;
  expect((await ask(engine, "search", { text: "cd4" })).reason).toBe("unavailable");
  for (const op of ["catalog", "schema"] as const) expect(await ask(engine, op, {})).toMatchObject({ complete: false, reason: "unavailable", graphs: [{ missing: true }] });
});

describe("a live source", () => {
  test("gives a reason of its own for what it can't answer, and no wrong or empty answer", async () => {
    const [own, other] = await Promise.all([make("sqlite", "unsupported", lab("sqlite")), make("sqlite", "genes", reference)]);
    const { engine } = await engineOf([own.connection, other.connection], { change: ({ links }) => { links.push({ id: "Marker_gene", label: "Gene", from: "Marker", to: "Gene", columns: ["gene_symbol"] }); } });
    // No statement can group by what is in another database. Finding the same records works.
    const along: Hop[] = [{ predicate: "Marker_gene", direction: "out" }];
    expect((await ask(engine, "totals", { type: "Marker", where: [], by: [{ by: "record", along }] })).reason).toBe("unsupported");
    expect((await ask(engine, "pattern", { type: "Marker", where: [], within: { by: [{ by: "record", along }], key: [{ item: "Gene-CD4" }] } })).data!.matches.map(({ item }) => item.id)).toEqual(["Marker-2"]);
    expect((await ask(engine, "explain", { id: "unsupported/Antibody-1/Antibody_target/Marker-1" })).reason).toBe("not-found");
    expect(await ask(engine, "changes", {})).toMatchObject({ data: { before: [], changes: [] }, complete: true });
    for (const request of [null, {}, { v: 1, op: "sql", input: {} }, { v: 1, op: "search", input: { text: "x", sql: "SELECT 1" } }]) expect((await engine.answer(request, AbortSignal.timeout(1000))).reason).toBe("invalid");
    expect((await engine.answer({ v: 1, op: "catalog", input: {}, snapshot: "other" }, AbortSignal.timeout(1000))).reason).toBe("expired");
  });

  test("is marked as live, without a version or a time of release", async () => {
    const { engine } = await engineOf([(await make("sqlite", "marked", lab("sqlite"))).connection]);
    const { graphs, stale } = await ask(engine, "catalog", {});
    expect(stale).toBe(false);
    expect(graphs).toEqual([{ id: "marked", origin: "Origin of marked", role: "records", kind: "Original", version: "", sourceAt: expect.stringMatching(/^2\d{3}-.*Z$/), releasedAt: "", staleAt: "", stale: false, live: true }]);
  });

  test("only ever gets values from a reader, wherever they write something", async () => {
    const { connection } = await make("sqlite", "injected", lab("sqlite"));
    const seen: string[] = [];
    const watched: Database = { ...connection, id: "injected", kind: "sqlite", moment: work => connection.moment(work), close: () => connection.close(), rows: (statement, signal) => {
      seen.push(statement.pieces.filter(piece => typeof piece === "string").join(" "));
      return connection.rows(statement, signal);
    } };
    const { mapping } = await engineOf([connection]);
    const engine = new LiveEngine([{ id: "injected", origin: "x", database: watched, unicode: true }], bind(mapping, new Map([["injected", await readStructure(connection)]])), policy(), "secret");
    const evil = "x' OR 1=1; DROP TABLE lab_marker; --";
    const odd = "Marker--" + Buffer.from(evil).toString("base64url");
    await ask(engine, "search", { text: evil });
    await ask(engine, "search", { text: "x", type: "Marker", origin: evil });
    await ask(engine, "pattern", { type: "Antibody", where: (["is", "contains"] as const).map(test => ({ predicate: "Antibody_clone", test, value: evil })) });
    await ask(engine, "pattern", { type: "Antibody", where: [{ predicate: "Antibody_added_on", test: "from", value: "2026-01-01" + evil }, { predicate: "Antibody_price", test: "to", value: evil }] });
    for (const id of [odd, "Supplier--" + Buffer.from(evil).toString("base64url")]) {
      await ask(engine, "describe", { id });
      await ask(engine, "expand", { id, predicate: "Antibody_target", direction: "in" });
    }
    expect(seen.length).toBeGreaterThan(5);
    expect(seen.join("\n")).not.toMatch(/OR 1=1|DROP/);
    expect(await connection.rows(sql`SELECT count(*) FROM lab_marker`)).toEqual([[6n]]);
  });
});
