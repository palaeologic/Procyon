/** Opens databases together with a mapping that covers all of them. */
import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { Unusable } from "../../server/releases.ts";
import { parseAddress, type Address } from "./address.ts";
import { connect, type Database } from "./connect.ts";
import { guess } from "./guess.ts";
import { parseMapping, type Mapping } from "./mapping.ts";
import { readStructure, type Structure } from "./structure.ts";

export interface Opened {
  databases: Database[];
  structures: Map<string, Structure>;
  mapping: Mapping;
  /** What a guess doesn't show, with the reason and how often. */
  leftOut: Map<string, number>;
}

/** Said already. With `--every`, the same addresses are read again and again. */
const warned = new Set<string>();

/** Reads every address, and says on the terminal when one of them weakens the protection of its connection. */
export function parseAddresses(texts: string[]): Address[] {
  const addresses = texts.map(parseAddress);
  const ids = addresses.map(({ id }) => id);
  const twice = ids.find((id, i) => ids.indexOf(id) !== i);
  if (twice !== undefined) throw new Unusable(`Two databases are called ${twice}. Give each one a name, such as first=postgres://… and second=postgres://…`);
  for (const { warning } of addresses) if (warning && !warned.has(warning)) {
    warned.add(warning);
    console.error(warning);
  }
  return addresses;
}

export function readMapping(path: string): Mapping {
  let json: string;
  try { json = readFileSync(path, "utf8"); } catch { throw new Unusable(`${basename(path)}: can't be read`); }
  return parseMapping(json, basename(path));
}

/** Never replaces a file, because someone may have changed the mapping in it. */
function write(path: string, text: string) {
  try { writeFileSync(path, text, { flag: "wx" }); } catch (error) {
    const exists = (error as { code?: string }).code === "EEXIST";
    throw new Unusable(`${basename(path)}: ${exists ? "is there already. To use it, write --mapping in place of --write-mapping" : "can't be written there"}`);
  }
}

/** `mapping` names a file to use in place of a guess, and `writeMapping` one that gets whatever is used. */
export interface MappingFiles { mapping?: string; writeMapping?: string }

/** Uses the mapping in a file, or guesses one. If one database can't be used, all are closed again. */
export async function openDatabases(texts: string[], { mapping: file, writeMapping }: MappingFiles = {}, longest?: number): Promise<Opened> {
  const databases = parseAddresses(texts).map(address => connect(address, longest));
  try {
    const structures = new Map(await Promise.all(databases.map(async one => [one.id, await readStructure(one)] as const)));
    const { mapping, leftOut } = file === undefined ? guess([...structures].map(([id, structure]) => ({ id, structure }))) : { mapping: readMapping(file), leftOut: new Map<string, number>() };
    if (!mapping.classes.length) throw new Unusable("There is no table with a key that this user may read, so there is nothing to show");
    if (writeMapping) write(writeMapping, formatMapping(mapping));
    return { databases, structures, mapping, leftOut };
  } catch (error) {
    await Promise.all(databases.map(one => one.close()));
    throw error;
  }
}

/** Lists and attributes take one line each, so that people find their way around the file. */
export const formatMapping = (mapping: Mapping) => JSON.stringify(mapping, null, 2)
  .replace(/\[\n\s+([^[\]{}]*?)\n\s+\]/g, (_, parts: string) => `[${parts.replace(/\n\s+/g, " ")}]`)
  .replace(/\{\n\s+([^{}]*?)\n\s+\}/g, (_, parts: string) => `{ ${parts.replace(/\n\s+/g, " ")} }`) + "\n";
