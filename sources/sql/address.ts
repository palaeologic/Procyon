/** Reads the address of a database: which one it is, how to sign in, and how the connection is protected. */
import { existsSync, readFileSync } from "node:fs";
import { basename, extname } from "node:path";
import type { SQL } from "bun";
import { Unusable } from "../../server/releases.ts";
import type { Kind } from "./statement.ts";

export interface Address {
  kind: Kind;
  /** Names the database in the mapping, in access rules and in messages. The address itself is never shown. */
  id: string;
  /** The file, for SQLite. */
  path: string;
  /** Everything the driver needs, so that it takes nothing from the environment. */
  server: SQL.PostgresOrMySQLOptions;
  /** What someone should know when the address weakens the protection of the connection. */
  warning?: string;
}

const KINDS: Record<string, Kind> = { "postgres:": "postgres", "postgresql:": "postgres", "mysql:": "mysql", "mariadb:": "mysql", "sqlite:": "sqlite" };
const PORTS = { postgres: 5432, mysql: 3306, sqlite: 0 };
const PASSWORDS = { postgres: "PGPASSWORD", mysql: "MYSQL_PWD", sqlite: "" };
/** Any other option is refused. PostgreSQL would take it as a setting, and one of those allows writing. */
const OPTIONS = ["host", "user", "password_file", "password_env", "sslmode", "sslrootcert"];
const SOCKETS = ["/var/run/postgresql", "/tmp"];

/** `lab=postgres://reader@db.example.org/lab` gives the database a name. Without one, it is called what it is called there. */
export function parseAddress(text: string): Address {
  const [, given, rest] = /^([A-Za-z0-9_-]{1,64})=(.*)$/s.exec(text) ?? [undefined, undefined, text];
  const scheme = /^[a-z]+:/i.exec(rest)?.[0].toLowerCase() ?? "";
  const kind = KINDS[scheme];
  if (!kind) throw new Unusable("An address starts with postgres://, mysql://, mariadb:// or sqlite:");
  if (kind === "sqlite") {
    const path = rest.slice(scheme.length).replace(/^\/\//, "");
    if (!path) throw new Unusable("An SQLite address names a file, such as sqlite:lab.sqlite3");
    return { kind, id: given ?? named(basename(path, extname(path))), path, server: {} };
  }
  let url: URL;
  try { url = new URL(rest); } catch { throw new Unusable("One of the addresses can't be read. Special characters in a name have to be written as %40 for @, for example"); }
  const database = decodeURIComponent(url.pathname.slice(1));
  const id = given ?? named(database);
  const unknown = [...url.searchParams.keys()].filter(key => !OPTIONS.includes(key));
  if (unknown.length || url.hash) throw new Unusable(`${id}: the address has an option that Procyon doesn't know. It knows ${OPTIONS.join(", ")}`);
  const option = (key: string) => url.searchParams.get(key) || undefined;
  const port = Number(url.port) || PORTS[kind];
  // Without a host, PostgreSQL's own programs use the socket on this computer.
  const socket = option("host") ?? (kind === "postgres" && !url.hostname ? SOCKETS.find(folder => existsSync(`${folder}/.s.PGSQL.${port}`)) : undefined);
  const hostname = url.hostname.replace(/^\[|\]$/g, "") || "localhost";
  const isHere = !!socket || ["localhost", "127.0.0.1", "::1"].includes(hostname);
  return {
    kind, id, path: "", ...protection(id, isHere, option("sslmode"), option("sslrootcert"), tls => ({
      adapter: kind, ...(socket ? { path: socket } : { hostname }), port, database: database || undefined, tls,
      username: option("user") ?? (decodeURIComponent(url.username) || undefined),
      password: password(id, option) ?? (decodeURIComponent(url.password) || process.env[PASSWORDS[kind]] || ""),
    })),
  };
}

/** A name that access rules and the mapping can use. */
const named = (text: string) => text.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64) || "database";

/** A password on the command line could be read by everyone who uses this computer. */
function password(id: string, option: (key: string) => string | undefined): string | undefined {
  const file = option("password_file"), variable = option("password_env");
  if (variable && process.env[variable] === undefined) throw new Unusable(`${id}: the variable that password_env names isn't set`);
  if (!file) return variable && process.env[variable];
  try { return readFileSync(file, "utf8").replace(/\r?\n$/, ""); } catch { throw new Unusable(`${id}: the file that password_file names can't be read`); }
}

function protection(id: string, isHere: boolean, mode: string | undefined, authority: string | undefined,
                    options: (tls: SQL.PostgresOrMySQLOptions["tls"]) => SQL.PostgresOrMySQLOptions): Pick<Address, "server" | "warning"> {
  let ca: string | undefined;
  try { ca = authority && readFileSync(authority, "utf8"); } catch { throw new Unusable(`${id}: the file that sslrootcert names can't be read`); }
  switch (mode ?? (isHere && !ca ? "prefer" : "verify-full")) {
    case "verify-full": return { server: options({ rejectUnauthorized: true, ...(ca ? { ca } : {}) }) };
    case "require": return {
      server: options({ rejectUnauthorized: false }),
      ...(isHere ? {} : { warning: `${id}: the connection is encrypted, but sslmode=require doesn't check who is at the other end. Someone on the network could pretend to be the database and read everything, the password included. Use verify-full if you can.` }),
    };
    case "prefer": case "disable": return {
      server: options(mode === "disable" ? "disable" : "prefer"),
      ...(isHere ? {} : { warning: `${id}: with sslmode=${mode} nothing makes sure that the connection is encrypted. Everyone on the network in between may be able to read and change what it carries. Use verify-full if you can.` }),
    };
    default: throw new Unusable(`${id}: sslmode is one of verify-full, require, prefer and disable`);
  }
}
