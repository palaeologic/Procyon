/**
 * Lists the third-party code Procyon ships or needs, with its licences.
 *
 *   bun scripts/notices.ts           write THIRD_PARTY_NOTICES.md
 *   bun scripts/notices.ts --check   write nothing, and fail if the file is out of date
 *
 * Both report every problem and exit with 1 if there is one. docs/licences.md has the policy.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const OUTPUT = "THIRD_PARTY_NOTICES.md";
const ARCHITECTURES = ["arm64", "amd64"];

/** Where a component is used, which is also the order of the sections. */
export type Group = "app" | "release" | "container" | "development" | "example";

export interface Component {
  /** Name used in approvals.toml, such as `npm:react`, `pypi:rdflib` or `bun`. */
  id: string;
  group: Group;
  name: string;
  version: string;
  /** SPDX expression, or undefined when nobody has stated one. */
  licence?: string;
  source: string;
  texts: string[];
  note?: string;
  /** For code inside another component: that component's id. */
  inside?: string;
}
/** With a `group`, the approval counts there and nowhere else. */
interface Approval { component: string; parts?: string[]; group?: Group; licences: string[]; condition: string }
interface Stated { package: string; licence: string; sha256: string; why: string }
interface Supplied { package: string; licence: string; source: string; texts: string[]; why: string }
export interface Policy { allowed: string[]; approved?: Approval[]; stated?: Stated[]; supplied?: Supplied[] }

type LockInfo = Partial<Record<"dependencies" | "optionalDependencies" | "peerDependencies", Record<string, string>>> &
  { optionalPeers?: string[]; os?: unknown; cpu?: unknown };
type LockEntry = [spec: string, registry?: string, info?: LockInfo, integrity?: string];
interface Lock {
  workspaces: Record<string, { dependencies?: Record<string, string>; optionalDependencies?: Record<string, string> }>;
  packages: Record<string, LockEntry>;
}
interface Part { name: string; version: string; licence: string; source: string; texts: string[]; note?: string }
interface Runtime extends Part { downloads: Record<string, { url: string; sha256: string }> }

const tidy = (text: string) => text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").replace(/\f/g, "\n")
  .replace(/[ \t]+$/gm, "").replace(/^\n+|\n+$/g, "");
export const digest = (text: string) => createHash("sha256").update(tidy(text)).digest("hex");

// Licence expressions

const COPYLEFT = /^(A?GPL|LGPL|MPL|EPL|CDDL|EUPL|OSL|CPL|QPL|SSPL|CECILL|MS-RL|Sleepycat|Artistic|ODbL|CC-BY-(NC-)?SA)\b/i;
export type Verdict = { kind: "allowed" | "approved" } | { kind: "copyleft" | "unknown"; licences: string[] };

/**
 * Judges an SPDX expression. With OR, one acceptable side is enough. With AND, every side
 * must be acceptable. An exception (WITH) only adds permissions, so an allowed licence
 * stays allowed with one.
 */
export function judge(expression: string | undefined, allowed: string[], approved: string[]): Verdict {
  const tokens = (expression ?? "").match(/[()]|[^\s()]+/g) ?? [];
  let at = 0;
  const rank = (v: Verdict) => ["allowed", "approved", "copyleft", "unknown"].indexOf(v.kind);
  const unknown = (): Verdict => ({ kind: "unknown", licences: [expression || "not stated"] });

  function leaf(): Verdict {
    if (tokens[at] === "(") {
      at++;
      const inner = either();
      return tokens[at++] === ")" ? inner : unknown();
    }
    const base = tokens[at++];
    if (!base || /^(AND|OR|WITH|\))$/.test(base)) return unknown();
    let name = base;
    if (tokens[at] === "WITH") {
      name += " WITH " + (tokens[at + 1] ?? "");
      at += 2;
    }
    if (allowed.includes(name) || allowed.includes(base)) return { kind: "allowed" };
    if (approved.includes(name)) return { kind: "approved" };
    return { kind: COPYLEFT.test(base) ? "copyleft" : "unknown", licences: [name] };
  }
  function both(): Verdict {
    let result = leaf();
    while (tokens[at] === "AND") {
      at++;
      const next = leaf();
      if ("licences" in result && "licences" in next)
        result = { kind: rank(next) > rank(result) ? next.kind : result.kind, licences: [...result.licences, ...next.licences] };
      else if (rank(next) > rank(result)) result = next;
    }
    return result;
  }
  function either(): Verdict {
    let result = both();
    while (tokens[at] === "OR") {
      at++;
      const next = both();
      if (rank(next) < rank(result)) result = next;
    }
    return result;
  }
  const result = either();
  return at === tokens.length ? result : unknown();
}

// Inventory

const LICENCE_FILE = /^(un)?(licen[sc]e|copying|copyright|notice)/i;
const json = (path: string) => JSON.parse(readFileSync(path, "utf8"));

function npm(root: string, policy: Policy, problems: string[]): Component[] {
  const lock = Bun.JSONC.parse(readFileSync(join(root, "bun.lock"), "utf8")) as Lock;
  const pkg = json(join(root, "package.json"));
  for (const field of ["dependencies", "devDependencies", "optionalDependencies"])
    for (const [name, version] of Object.entries<string>(pkg[field] ?? {}))
      if (!/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(version)) problems.push(`npm:${name}: package.json asks for "${version}", not one exact version`);

  // A nested copy is keyed by its path, so look beside the parent first and then further up.
  const find = (from: string, name: string) => {
    for (let path = from; path; path = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "")
      if (lock.packages[`${path}/${name}`]) return `${path}/${name}`;
    return lock.packages[name] ? name : undefined;
  };
  const shipped = new Set<string>();
  const visit = (key: string | undefined) => {
    if (!key || shipped.has(key)) return;
    shipped.add(key);
    const info = lock.packages[key]![2] ?? {};
    const optional = info.optionalPeers ?? [];
    for (const name of Object.keys({ ...info.dependencies, ...info.optionalDependencies })) visit(find(key, name));
    for (const name of Object.keys(info.peerDependencies ?? {})) if (!optional.includes(name)) visit(find(key, name));
  };
  const own = lock.workspaces[""] ?? {};
  for (const name of Object.keys({ ...own.dependencies, ...own.optionalDependencies })) {
    if (!lock.packages[name]) problems.push(`npm:${name}: not in bun.lock`);
    visit(find("", name));
  }

  return Object.entries(lock.packages).map(([key, [spec, , info, integrity]]) => {
    const split = spec.lastIndexOf("@");
    const name = spec.slice(0, split), version = spec.slice(split + 1);
    const id = `npm:${name}`;
    if (!/^\d+\.\d+\.\d+/.test(version)) problems.push(`${id}: no pinned version in bun.lock`);
    if (typeof integrity !== "string" || !/^sha(256|384|512)-/.test(integrity)) problems.push(`${id}: no integrity hash in bun.lock`);
    const component: Component = { id, group: shipped.has(key) ? "app" : "development", name, version, source: "", texts: [] };
    const supplied = policy.supplied?.find(entry => entry.package === id);
    // The result must not depend on which system runs this.
    if ((info?.os || info?.cpu) && !supplied) {
      problems.push(`${id}: only some systems install it, so its licence must be written in approvals.toml`);
      return component;
    }
    const folder = join(root, ...(key.match(/@[^/]+\/[^/]+|[^/]+/g) ?? []).flatMap(part => ["node_modules", part]));
    if (supplied) return component;
    if (!existsSync(join(folder, "package.json"))) {
      problems.push(`${id}: not installed. Run bun install`);
      return component;
    }
    const meta = json(join(folder, "package.json"));
    if (meta.version !== version) problems.push(`${id}: ${meta.version} is installed, but bun.lock has ${version}. Run bun install`);
    const url: string = typeof meta.repository === "string" ? meta.repository : meta.repository?.url ?? "";
    component.source = /^[\w.-]+\/[\w.-]+$/.test(url) ? `https://github.com/${url}`
      : url.replace(/^git\+/, "").replace(/^git:/, "https:").replace(/\.git$/, "") || `https://www.npmjs.com/package/${name}`;
    if (typeof meta.license === "string") component.licence = meta.license;
    component.texts = readdirSync(folder, { withFileTypes: true })
      .filter(file => file.isFile() && LICENCE_FILE.test(file.name) && !/\.([cm]?[jt]s|json)$/.test(file.name))
      .map(file => file.name).sort().map(file => readFileSync(join(folder, file), "utf8"));
    return component;
  });
}

const CLASSIFIERS: Record<string, string> = {
  "OSI Approved :: MIT License": "MIT",
  "OSI Approved :: ISC License (ISCL)": "ISC",
  "OSI Approved :: Python Software Foundation License": "PSF-2.0",
  "OSI Approved :: Mozilla Public License 2.0 (MPL 2.0)": "MPL-2.0",
};

/**
 * Problems with code that a wheel carries besides its own. Wheels name what was compiled or
 * copied into them in lists of parts (PEP 770), and keep copied libraries in a folder of their own.
 */
function wheelProblems(folder: string, component: Component, policy: Policy): string[] {
  interface Listed { name: string; scope?: string; licenses?: { expression?: string; license?: { id?: string; name?: string } }[] | null }
  const lists = join(folder, "sboms");
  const listed: Listed[] = existsSync(lists) ? readdirSync(lists).flatMap(file => json(join(lists, file)).components ?? []) : [];
  const problems = listed.filter(({ name, scope }) => scope !== "excluded" && name !== component.name).flatMap(({ name, licenses }) => {
    const licence = licenses?.map(one => one.expression ?? one.license?.id ?? one.license?.name ?? "").join(" AND ");
    const verdict = assess({ ...component, name, licence, inside: component.id }, policy);
    return "licences" in verdict ? [`${component.id}/${name}: ${verdict.licences.join(", ")} is not approved. The wheel lists it as one of its parts`] : [];
  });
  const copied = /^[^,\n]+\.(libs|dylibs)\//m.test(readFileSync(join(folder, "RECORD"), "utf8"));
  return copied && !listed.length ? [...problems, `${component.id}: the wheel carries libraries of others and doesn't list them`] : problems;
}

/** Reads the packages of a requirements file from the environment beside it. */
function python(root: string, file: string, group: Group, policy: Policy, problems: string[]): Component[] {
  if (!existsSync(join(root, file))) {
    if (group === "release") problems.push(`${file}: missing`);
    return [];
  }
  const canonical = (name: string) => name.toLowerCase().replace(/[-_.]+/g, "-");
  const environment = join(dirname(file), ".venv"), lib = join(root, environment, "lib");
  const versions = existsSync(lib) ? readdirSync(lib).filter(name => name.startsWith("python")) : [];
  const site = versions.length === 1 ? join(lib, versions[0]!, "site-packages") : undefined;
  if (!site) problems.push(`${environment}: expected one Python environment there. ${group === "example" ? join(dirname(file), "README.md") : "CONTRIBUTING.md"} says how to make it`);
  const installed = new Map(site ? readdirSync(site).filter(name => name.endsWith(".dist-info"))
    .map(name => [canonical(name.replace(/-[^-]+\.dist-info$/, "")), join(site, name)]) : []);

  const lines = readFileSync(join(root, file), "utf8").replace(/\\\r?\n/g, " ").split("\n")
    .map(line => line.replace(/(^|\s)#.*/, "").trim()).filter(Boolean);
  return lines.flatMap(line => {
    if (line.startsWith("-")) {
      problems.push(`${file}: "${line.split(/\s/)[0]}" is not supported here. List each package with its version and hashes`);
      return [];
    }
    const name = canonical(/^[A-Za-z0-9._-]+/.exec(line)?.[0] ?? line);
    const id = `pypi:${name}`;
    const version = /^[A-Za-z0-9._-]+(?:\[[^\]]*\])?\s*==\s*([^\s;*]+)(?=\s|;|$)/.exec(line)?.[1];
    if (!version) problems.push(`${id}: no pinned version in ${file}`);
    if (!/--hash=sha256:[0-9a-f]{64}(\s|$)/.test(line)) problems.push(`${id}: no integrity hash in ${file}`);
    const component: Component = { id, group, name, version: version ?? "", source: `https://pypi.org/project/${name}/`, texts: [] };
    const folder = installed.get(name);
    if (!folder) {
      if (site) problems.push(`${id}: not installed in ${environment}. Use Python 3.10, the only version that needs every package`);
      return [component];
    }
    problems.push(...wheelProblems(folder, component, policy));
    if (policy.supplied?.some(entry => entry.package === id)) return [component];
    const header = readFileSync(join(folder, "METADATA"), "utf8").replace(/\r\n/g, "\n").split("\n\n")[0]!;
    const all = (key: string) => [...header.matchAll(new RegExp(`^${key}: (.+)$`, "gim"))].map(match => match[1]!.trim());
    const actual = all("Version")[0];
    if (version && actual !== version) problems.push(`${id}: ${actual} is installed, but ${file} has ${version}`);
    const links = all("Project-URL").map(value => value.split(/,\s*/) as [string, string]);
    component.source = links.find(([label]) => /^(source|repository|source code|code|github)$/i.test(label))?.[1]
      ?? links.find(([label]) => /^homepage$/i.test(label))?.[1] ?? all("Home-page")[0] ?? component.source;
    component.source = component.source.replace(/\.git$/, "");
    const declared = all("License-Expression")[0] ?? all("License")[0];
    const classifiers = all("Classifier").filter(value => value.startsWith("License :: "));
    component.licence = declared && /^(BSD-[23]-Clause|[\w.-]*-\d[\w.-]*|MIT|ISC|Zlib)(\s|$)/.test(declared) ? declared
      : classifiers.length === 1 ? CLASSIFIERS[classifiers[0]!.slice("License :: ".length)] : undefined;
    const sub = join(folder, "licenses");
    const files = [
      ...readdirSync(folder, { withFileTypes: true }).filter(item => item.isFile() && (LICENCE_FILE.test(item.name) || /^authors/i.test(item.name)))
        .map(item => join(folder, item.name)),
      ...(existsSync(sub) ? readdirSync(sub, { recursive: true, withFileTypes: true }).filter(item => item.isFile())
        .map(item => join(item.parentPath, item.name)) : []),
    ];
    component.texts = files.sort().map(path => readFileSync(path, "utf8"));
    return [component];
  });
}

function text(root: string, path: string, owner: string, problems: string[]) {
  const full = join(root, "notices", path);
  if (existsSync(full)) return readFileSync(full, "utf8");
  problems.push(`${owner}: notices/${path} is missing`);
  return "";
}

function container(root: string, problems: string[]): Component[] {
  const runtime: Record<string, Runtime> = json(join(root, "packaging/runtime.json"));
  const bun = runtime.bun?.version, wanted = json(join(root, "package.json")).engines?.bun;
  if (bun !== wanted) problems.push(`bun: packaging/runtime.json has ${bun}, but package.json asks for ${wanted}`);
  return Object.entries(runtime).map(([id, part]) => {
    if (!part.version) problems.push(`${id}: no pinned version in packaging/runtime.json`);
    for (const arch of ARCHITECTURES)
      if (!/^[0-9a-f]{64}$/.test(part.downloads?.[arch]?.sha256 ?? "")) problems.push(`${id}: no integrity hash for ${arch} in packaging/runtime.json`);
    const { name, version, licence, source, note } = part;
    return { id, group: "container", name, version, licence, source, note, texts: part.texts.map(path => text(root, path, id, problems)) };
  });
}

/** Files in this repository that were made from someone else's work. */
function files(root: string, problems: string[]): Component[] {
  if (!existsSync(join(root, "notices/files.json"))) return [];
  return Object.entries<Part>(json(join(root, "notices/files.json"))).map(([path, { name, version, licence, source, note, texts }]) => {
    if (!existsSync(join(root, path))) problems.push(`${path}: listed in notices/files.json but missing`);
    return { id: `file:${path}`, group: "app", name, version, licence, source, note, texts: texts.map(one => text(root, one, path, problems)) };
  });
}

/** Code that a component carries inside it and its own metadata doesn't mention. */
function parts(root: string, components: Component[], problems: string[]): Component[] {
  const lists: Record<string, { version: string; parts: Part[] }> = json(join(root, "notices/parts.json"));
  return Object.entries(lists).flatMap(([id, list]) => {
    const parent = components.find(component => component.id === id);
    if (!parent) {
      problems.push(`${id}: listed in notices/parts.json but no longer used`);
      return [];
    }
    if (parent.version !== list.version)
      problems.push(`${id}: notices/parts.json describes ${list.version}, not ${parent.version}. Look again at what it carries`);
    return list.parts.map(({ name, version, licence, source, note, texts }) => ({
      id: `${id}/${name}`, group: parent.group, inside: id, name, version, licence, source, note,
      texts: texts.map(path => text(root, path, `${id}/${name}`, problems)),
    }));
  });
}

const digests = (component: Component) => component.texts.map(digest).join(" or ") || "(no text)";

export function inventory(root: string): { components: Component[]; policy: Policy; problems: string[] } {
  const problems: string[] = [];
  const policy = Bun.TOML.parse(readFileSync(join(root, "notices/approvals.toml"), "utf8")) as unknown as Policy;
  const components = [
    ...npm(root, policy, problems),
    ...python(root, "requirements.txt", "release", policy, problems),
    ...python(root, "requirements-dev.txt", "development", policy, problems),
    ...container(root, problems),
    ...["requirements.txt", "requirements-source.txt"].flatMap(file => python(root, `examples/django-lab/${file}`, "example", policy, problems)),
    ...files(root, problems),
  ];
  for (const component of components) {
    const supplied = policy.supplied?.find(entry => entry.package === component.id);
    if (supplied) {
      component.licence = supplied.licence;
      component.source = supplied.source;
      component.texts = supplied.texts.map(path => text(root, path, component.id, problems));
    }
    const stated = policy.stated?.find(entry => entry.package === component.id);
    if (stated) {
      if (component.texts.some(value => digest(value) === stated.sha256)) component.licence = stated.licence;
      else problems.push(`${component.id}: its licence text changed since someone read it. Read it again and update approvals.toml with ${digests(component)}`);
    }
  }
  for (const entry of [...policy.stated ?? [], ...policy.supplied ?? []])
    if (!components.some(component => component.id === entry.package)) problems.push(`${entry.package}: in approvals.toml but no longer used`);
  components.push(...parts(root, components, problems));

  for (const component of components) {
    component.texts = component.texts.map(tidy).filter(Boolean);
    if (!component.texts.length) problems.push(`${component.id}: no licence text found`);
    const verdict = assess(component, policy);
    if (verdict.kind === "copyleft") problems.push(`${component.id}: ${verdict.licences.join(", ")} is copyleft and has no recorded approval`);
    if (verdict.kind === "unknown") problems.push(`${component.id}: licence ${verdict.licences.join(", ")} is not on the allow list. Its text has the SHA-256 ${digests(component)}`);
  }
  return { components, policy, problems: [...new Set(problems)] };
}

export function assess(component: Component, policy: Policy): Verdict {
  const approved = (policy.approved ?? []).filter(entry => (!entry.group || entry.group === component.group) && (component.inside
    ? entry.component === component.inside && entry.parts?.includes(component.name)
    : entry.component === component.id && !entry.parts));
  return judge(component.licence, policy.allowed, approved.flatMap(entry => entry.licences));
}

// Output

const SECTIONS: [Group, string, string][] = [
  ["app", "App and server", "These npm packages, and files made from the work of others, are built into `dist/`."],
  ["release", "Release step", "`python -m release` uses these Python packages. `requirements.txt` installs them. They are not in the container."],
  ["container", "Bun and the container", "Bun runs the server and all development commands. The container recipe adds the three libraries that Bun needs. [packaging/README.md](packaging/README.md) says where to get the sources and how to relink them."],
  ["development", "Development only", "These packages check and test Procyon. Procyon doesn't distribute them, so their texts are not repeated here. Each package carries its own."],
  ["example", "Example project only", "`examples/django-lab` and its tests need these Python packages. Procyon doesn't: it neither contains nor installs them. Each package carries its own text."],
];

export function render(components: Component[], policy: Policy): string {
  const numbers = new Map<string, number>(), texts: string[] = [], users: string[][] = [];
  const order = (a: Component, b: Component) => a.name.toLowerCase() < b.name.toLowerCase() ? -1 : a.name === b.name ? 0 : 1;
  const cell = (value: string) => value.replaceAll("|", "\\|");
  const refer = (component: Component) => [...new Set(component.texts.map(value => {
    const key = value.replace(/\s+/g, " ");
    if (!numbers.has(key)) {
      numbers.set(key, texts.push(value));
      users.push([]);
    }
    const number = numbers.get(key)!;
    if (!users[number - 1]!.includes(component.name)) users[number - 1]!.push(component.name);
    return `[${number}](#text-${number})`;
  }))].join(", ");
  const table = (list: Component[], withTexts: boolean) => [
    `| Name | Version | Licence |${withTexts ? " Texts |" : ""}`,
    `|---|---|---|${withTexts ? "---|" : ""}`,
    ...list.sort(order).map(component => {
      const verdict = assess(component, policy).kind;
      const mark = verdict === "approved" ? " (approved)" : verdict === "allowed" ? "" : " (**not approved**)";
      const version = /^[0-9a-f]{40}$/.test(component.version) ? component.version.slice(0, 12) : component.version;
      return `| [${cell(component.name)}](${component.source}) | ${version} | ${cell(component.licence ?? "Unknown")}${mark} |${withTexts ? ` ${refer(component)} |` : ""}`;
    }),
  ];
  const notes = (list: Component[]) => {
    const said = list.filter(component => component.note);
    return said.length ? ["", ...said.map(component => `- ${component.name}: ${component.note}`)] : [];
  };

  const out = [
    "# Third-party notices", "",
    "Procyon itself is under the [MIT License](LICENSE). This file lists the code of others that it uses, with the licence of each and the full texts.", "",
    "`bun run notices` writes this file. Don't edit it by hand. [docs/licences.md](docs/licences.md) explains the policy.",
  ];
  for (const [group, title, about] of SECTIONS) {
    const own = components.filter(component => component.group === group && !component.inside);
    if (!own.length) continue;
    const full = group !== "development" && group !== "example";
    out.push("", `## ${title}`, "", about, "", ...table(own, full), ...notes(own));
    for (const parent of own) {
      const inner = components.filter(component => component.inside === parent.id);
      if (inner.length) out.push("", `### Inside ${parent.name}`, "", ...table(inner, true), ...notes(inner));
    }
  }
  out.push("", "## Texts");
  texts.forEach((value, index) => {
    const fence = "`".repeat(Math.max(3, ...[...value.matchAll(/`+/g)].map(match => match[0].length + 1)));
    out.push("", `### Text ${index + 1}`, "", `For ${users[index]!.join(", ")}.`, "", fence + "text", value, fence);
  });
  return out.join("\n") + "\n";
}

/** Everything wrong with the project's third-party code, or with the notice file. */
export function check(root: string): string[] {
  const { components, policy, problems } = inventory(root);
  const path = join(root, OUTPUT);
  if (!existsSync(path) || readFileSync(path, "utf8") !== render(components, policy)) problems.push(`${OUTPUT}: out of date. Run bun run notices`);
  return problems;
}

export function write(root: string): string[] {
  const { components, policy, problems } = inventory(root);
  writeFileSync(join(root, OUTPUT), render(components, policy));
  return problems;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.some(arg => arg !== "--check")) throw Error("Usage: bun scripts/notices.ts [--check]");
  const root = join(import.meta.dir, "..");
  const problems = args.length ? check(root) : write(root);
  for (const problem of problems) console.error(problem);
  console.log(problems.length ? `${problems.length} problems` : `${OUTPUT} is complete and up to date`);
  process.exitCode = problems.length ? 1 : 0;
}
