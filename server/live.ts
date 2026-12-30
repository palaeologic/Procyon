/**
 * Live databases in place of released graphs. They say what there is to read, and answer. Each is
 * one graph that rests on no other, so access rules work for them as they do for a release.
 */
import { readFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { identifier, text } from "../contract/check.ts";
import type { GraphEntry, Policy } from "../contract/release.ts";
import { Stopped } from "../engine/run.ts";
import { sort, tell } from "../sources/index.ts";
import { connect, type Database } from "../sources/sql/connect.ts";
import { matches } from "../sources/sql/dialect.ts";
import { words } from "../sources/sql/guess.ts";
import { openDatabases, parseAddresses, readMapping } from "../sources/sql/index.ts";
import { LiveEngine } from "../sources/sql/live.ts";
import { bind, fits, type Mapping, type Model } from "../sources/sql/mapping.ts";
import { sql } from "../sources/sql/statement.ts";
import { readStructure, type Structure } from "../sources/sql/structure.ts";
import type { Report } from "./log.ts";
import { Refused, type Answers, type Plan } from "./pool.ts";
import { Unusable, type Live, type ReleaseSource } from "./releases.ts";
import { token } from "./sessions.ts";
import type { Job } from "./worker.ts";

export interface LiveOptions {
  policy: Policy;
  report: Report;
  /** Milliseconds one answer may take. */
  deadline?: number;
}
/** `origin` is what readers see as the source. */
interface Named { origin: string; database: Database }

/** Answers at once for everybody together, and engines that are kept. */
const AT_ONCE = 64, MOST = 64;
/** Milliseconds until a database that was away is tried again. */
const AGAIN = 10_000;
/** Seconds after which a database ends a statement by itself, in case nobody could tell it to. */
const LONGEST = 10;

export class LiveDatabases implements Pick<ReleaseSource, "live">, Answers {
  /** What the mapping calls the data as a whole. */
  readonly title: string;
  private readonly named: ReadonlyMap<string, Named>;
  private structures!: ReadonlyMap<string, Structure>;
  private model!: Model;
  /** One engine for each exact set of databases. It never hears of the others. */
  private readonly engines = new Map<string, LiveEngine>();
  /** What the operator has heard about each database last. */
  private readonly troubles = new Map<string, string>();
  private readonly secret = token();
  private readonly timer: ReturnType<typeof setInterval>;
  private answering = 0;

  /** `structures` may lack a database that hasn't answered yet. It is asked again until it does. */
  constructor(databases: Named[], structures: ReadonlyMap<string, Structure>, private readonly mapping: Mapping, private readonly options: LiveOptions) {
    this.title = mapping.title;
    this.named = new Map(databases.map(one => [one.database.id, one]));
    this.use(structures);
    // Finds out now, and not at the first question, whether the mapping and the policy can be used.
    this.engine([...this.named.keys()]);
    this.timer = setInterval(() => void this.look(), AGAIN);
    this.timer.unref();
  }

  live(): Promise<Live> {
    return Promise.resolve({ graphs: [...this.named].map(([id, { origin }]) => entry(id, origin)), late: [], quarantined: [], namespaces: {} });
  }

  prepare() { /* A database is always ready. */ }

  async run({ graphs }: Plan, job: Job, signal?: AbortSignal): Promise<string> {
    if (this.answering >= AT_ONCE) throw new Refused("busy");
    const stop = new AbortController();
    const leave = () => stop.abort(new Stopped("cancelled"));
    const timer = setTimeout(() => stop.abort(new Stopped("timeout")), this.options.deadline ?? 3000);
    signal?.addEventListener("abort", leave, { once: true });
    if (signal?.aborted) leave();
    this.answering++;
    try {
      const engine = this.engine(graphs.map(({ id }) => id));
      if (job.kind === "ask") return JSON.stringify(await engine.answer(job.request, stop.signal));
      if (job.kind === "view") return JSON.stringify(await engine.visible(job.view, stop.signal) ?? null);
      if (job.kind === "views") return JSON.stringify(await engine.named(job.views, stop.signal));
      // Nobody is offered the others, because SPARQL and GraphQL need released data.
      throw new Refused("unsupported");
    } catch (error) {
      if (error instanceof Stopped) throw new Refused(error.reason);
      if (error instanceof Unusable) throw new Refused("unavailable");
      throw error;
    } finally {
      this.answering--;
      clearTimeout(timer);
      signal?.removeEventListener("abort", leave);
    }
  }

  async close() {
    clearInterval(this.timer);
    await Promise.all([...this.named.values()].map(({ database }) => database.close()));
  }

  /** Asks each database that nobody has seen the tables of yet. From then on, it takes part. */
  async look() {
    await Promise.all([...this.named].map(async ([id, { database }]) => {
      if (this.structures.has(id)) return;
      try {
        const signal = AbortSignal.timeout(AGAIN), structure = await readStructure(database, signal);
        await checkPolicy(database, this.options.policy, signal);
        this.use(new Map([...this.structures, [id, structure]]));
        this.trouble(id);
      } catch (error) {
        this.trouble(id, error instanceof Unusable ? error.message : `${id}: can't be read`);
      }
    }));
  }

  /** Changes nothing if the mapping doesn't fit. */
  private use(structures: ReadonlyMap<string, Structure>) {
    this.model = bind(this.mapping, new Map([...this.named.keys()].map(id => [id, structures.get(id)])));
    this.structures = structures;
    this.engines.clear();
  }

  private engine(ids: string[]): LiveEngine {
    const key = ids.join(" ");
    const known = this.engines.get(key);
    if (known) return known;
    const engine = new LiveEngine(ids.map(id => {
      const { origin, database } = this.named.get(id)!, structure = this.structures.get(id);
      return { id, origin, database: structure ? this.watched(database) : unseen(database), unicode: structure?.unicode ?? false };
    }), this.model, this.options.policy, this.secret);
    const [oldest] = this.engines.keys();
    if (this.engines.size >= MOST) this.engines.delete(oldest);
    this.engines.set(key, engine);
    return engine;
  }

  /** Tells the operator when a database stops answering, and when it is back. */
  private watched(database: Database): Database {
    const { id, kind } = database;
    return {
      id, kind, close: () => database.close(), moment: work => database.moment(work),
      rows: async (statement, signal) => {
        try {
          const rows = await database.rows(statement, signal);
          this.trouble(id);
          return rows;
        } catch (error) {
          if (error instanceof Unusable) this.trouble(id, error.message);
          throw error;
        }
      },
    };
  }

  private trouble(id: string, message?: string) {
    if (this.troubles.get(id) === message) return;
    this.options.report(message === undefined ? "database-back" : "database-failed", message ?? `${id}: answers again`);
    if (message === undefined) this.troubles.delete(id);
    else this.troubles.set(id, message);
  }
}

/** A database as access rules see it. Everything that only a release has is empty. */
const entry = (id: string, origin: string): GraphEntry => ({
  id, origin, role: "ontology", kind: "Original", state: "released", requires: [], audience: id, iri: "", version: "", mapping: "", sourceAt: "", releasedAt: "", staleAt: "",
  counts: { items: 0, facts: 0, values: 0, notes: 0 }, sha256: "", rdf: "",
});

/** What the mapping says about the tables of this database could still be wrong, so nothing is asked of it. */
const unseen = ({ id, kind }: Database): Database => {
  const refuse = () => Promise.reject(new Unusable(`${id}: hasn't answered yet`));
  return { id, kind, rows: refuse, moment: refuse, close: () => Promise.resolve() };
};

/** Each pattern of the policy has to work in each database, or it would protect nothing there. */
async function checkPolicy(database: Database, { prohibited: { patterns } }: Policy, signal?: AbortSignal) {
  for (const [i, pattern] of patterns.entries()) {
    await database.rows(sql`SELECT ${matches(sql`'x'`, pattern, database.kind)}`, signal).catch(() => { throw new Unusable(`${database.id}: this database can't use pattern ${i + 1} of the policy`); });
  }
}

/** For someone's own computer: takes the databases and options that an import does. */
export async function openLive(args: string[], options: LiveOptions): Promise<LiveDatabases> {
  const { databases: addresses, apis, tables, rest, ...files } = sort(args);
  if (!addresses.length || [...apis, ...tables, ...rest].length) throw new Unusable("Only databases can be shown live. Name at least one, for example: postgres://reader@localhost/lab");
  const { databases, structures, mapping, leftOut } = await openDatabases(addresses, files, LONGEST);
  try {
    await Promise.all(databases.map(database => checkPolicy(database, options.policy)));
    tell(leftOut);
    return new LiveDatabases(databases.map(database => ({ origin: databases.length > 1 ? words(database.id) : mapping.title, database })), structures, mapping, options);
  } catch (error) {
    await Promise.all(databases.map(database => database.close()));
    throw error;
  }
}

/**
 * For a deployment: a file that names the databases and the mapping. One that doesn't answer, or
 * whose tables aren't what the mapping says, is reported and tried again. The others don't wait for it.
 */
export async function deployLive(path: string, options: LiveOptions): Promise<LiveDatabases> {
  const file = basename(path);
  let config: unknown;
  try { config = JSON.parse(readFileSync(path, "utf8")); } catch { throw new Unusable(`${file}: can't be read, or isn't valid JSON`); }
  fits(file, config, { v: value => value === 1, mapping: text(1, 4096), databases: Array.isArray });
  const { databases, mapping } = config as unknown as { databases: { id: string; origin: string; address: string }[]; mapping: string };
  databases.forEach((one, i) => fits(`${file}: databases[${i}]`, one, { id: identifier, origin: text(1, 256), address: text(1, 4096) }));
  const addresses = parseAddresses(databases.map(({ id, address }) => `${id}=${address}`));
  const known = readMapping(resolve(dirname(path), mapping));
  const live = new LiveDatabases(addresses.map((address, i) => ({ origin: databases[i].origin, database: connect(address, LONGEST) })), new Map(), known, options);
  await live.look();
  return live;
}
