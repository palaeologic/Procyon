/**
 * Reads what a GraphQL API lists, and writes it with `Export`. The API describes its own types, and
 * every question is made from that description. Only queries are ever sent.
 */
import { readFileSync } from "node:fs";
import { Unusable } from "../server/releases.ts";
import type { Tables } from "./csv.ts";
import type { Export } from "./export.ts";
import { API } from "./graphql/api.ts";
import { Plan } from "./graphql/plan.ts";
import { Reading } from "./graphql/read.ts";
import { readTypes } from "./graphql/types.ts";
import { words } from "./sql/guess.ts";

export interface Options {
  /** Sent with every query, and never shown. */
  headers?: Record<string, string>;
  /** Classes to read, instead of all. */
  only?: string[];
  /** Fields such as `Supplier.contactEmail`, to read although their names sound private. */
  also?: string[];
}

/** Reads everything that the API lists. What it can't get, it counts and names. */
export async function importGraphql(address: URL, to: Export, { headers = {}, only, also }: Options = {}): Promise<Tables> {
  const api = new API(address, headers);
  return new Reading(api, new Plan(await readTypes(api), only, also), to).everything();
}

/** `lab=https://lab.example.org/graphql` gives the API a name. Without one, it is called after its host. */
export function parseApi(text: string): { address: URL; name: string; title: string; base: string } {
  const [, given, rest] = /^(?:([\w-]+)=)?(.*)$/s.exec(text)!;
  const address = URL.parse(rest);
  if (!address) throw new Unusable("The address of the API can't be read");
  const name = given ?? address.hostname;
  return { address, name, title: given ? words(given) : `API at ${name}`, base: `https://example.org/${name}/` };
}

/** What tells the API who asks. Everyone who uses this computer could read it on the command line, so it comes from a file or a variable. */
export function readHeaders(file?: string): Record<string, string> {
  const { GRAPHQL_AUTHORIZATION: authorization } = process.env;
  const headers: Record<string, string> = authorization ? { authorization } : {};
  let text: string;
  try { text = file ? readFileSync(file, "utf8") : ""; } catch { throw new Unusable("The file that --headers names can't be read"); }
  for (const line of text.split(/\r?\n/).filter(line => line.trim())) {
    const [, name, value] = /^([\w-]+):\s*(\S.*?)\s*$/.exec(line) ?? [];
    if (!name) throw new Unusable("Each line of the file with headers has to be a name, a colon and a value, such as Authorization: Bearer 1234");
    headers[name.toLowerCase()] = value;
  }
  return headers;
}
