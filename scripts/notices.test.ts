import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { check, digest, judge, write } from "./notices.ts";

const HASH = "a".repeat(64);
const MIT = "MIT License\n\nPermission is hereby granted.";
let root: string;

const put = (path: string, content: string | object) => {
  const full = join(root, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, typeof content === "string" ? content : JSON.stringify(content));
};
const swap = (path: string, from: string, to: string) => {
  const before = readFileSync(join(root, path), "utf8");
  expect(before).toContain(from);
  writeFileSync(join(root, path), before.replace(from, to));
};
const install = (name: string, licence: string, version = "1.0.0", folder = `node_modules/${name}`) => {
  put(`${folder}/package.json`, { name, version, license: licence, repository: `https://example.org/${name}` });
  put(`${folder}/LICENSE`, `${MIT}\nCopyright ${name} ${version}`);
};
const pip = (name: string, header: string, licence = `${MIT}\nCopyright ${name}`, home = "") => {
  put(`${home}.venv/lib/python3.10/site-packages/${name}-2.0.dist-info/METADATA`, `Name: ${name}\nVersion: 2.0\n${header}\n\nAbout`);
  put(`${home}.venv/lib/python3.10/site-packages/${name}-2.0.dist-info/licenses/LICENSE`, licence);
  put(`${home}.venv/lib/python3.10/site-packages/${name}-2.0.dist-info/RECORD`, `${name}/__init__.py,sha256=x,1\n`);
};
/** Adds a list of parts to the wheel, the way build tools do. */
const carry = (...components: object[]) => put(".venv/lib/python3.10/site-packages/graph-2.0.dist-info/sboms/parts.json", { components });

// A small project in which everything is in order. Each test breaks one thing.
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "procyon-notices-"));
  put("package.json", { engines: { bun: "1.0.0" }, dependencies: { app: "1.0.0" }, devDependencies: { "@tools/lint": "1.0.0" } });
  // Written the way Bun writes it, with trailing commas.
  put("bun.lock", `{
    "lockfileVersion": 2,
    "workspaces": { "": { "dependencies": { "app": "1.0.0", }, "devDependencies": { "@tools/lint": "1.0.0", }, }, },
    "packages": {
      "app": ["app@1.0.0", "", { "dependencies": { "deep": "^1.0.0" } }, "sha512-app=="],
      "deep": ["deep@1.0.0", "", {}, "sha512-deep=="],
      "@tools/lint": ["@tools/lint@1.0.0", "", { "dependencies": { "deep": "^2.0.0" } }, "sha512-lint=="],
      "@tools/lint/deep": ["deep@2.0.0", "", {}, "sha512-deeper=="],
    },
  }`);
  install("app", "MIT");
  install("deep", "ISC");
  install("@tools/lint", "MIT");
  install("deep", "ISC", "2.0.0", "node_modules/@tools/lint/node_modules/deep");
  put("requirements.txt", `# Release step\ngraph[html]==2.0 \\\n    --hash=sha256:${HASH}\n`);
  pip("graph", "License-Expression: BSD-3-Clause");
  put("packaging/runtime.json", { bun: {
    name: "Bun", version: "1.0.0", licence: "MIT", source: "https://example.org/bun", texts: ["bun.txt"],
    downloads: { arm64: { url: "", sha256: HASH }, amd64: { url: "", sha256: HASH } },
  } });
  put("notices/bun.txt", MIT + "\nCopyright Bun");
  put("notices/lgpl.txt", "GNU LESSER GENERAL PUBLIC LICENSE");
  put("notices/parts.json", { bun: { version: "1.0.0", parts: [
    { name: "Engine", version: "7", licence: "LGPL-2.1-or-later", source: "https://example.org/engine", texts: ["lgpl.txt"] },
  ] } });
  put("notices/approvals.toml", `allowed = ["MIT", "ISC", "BSD-3-Clause"]
[[approved]]
component = "bun"
parts = ["Engine"]
licences = ["LGPL-2.1-or-later"]
condition = "Unmodified"
`);
  expect(write(root)).toEqual([]);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("a project in order passes, and lists what it ships apart from what it only develops with", () => {
  expect(check(root)).toEqual([]);
  const file = readFileSync(join(root, "THIRD_PARTY_NOTICES.md"), "utf8");
  const [shipped, development] = file.split("## Development only");
  expect(shipped).toContain("[deep](https://example.org/deep) | 1.0.0");
  expect(shipped).not.toContain("@tools/lint");
  expect(development).toContain("[@tools/lint](https://example.org/@tools/lint) | 1.0.0");
  expect(development).toContain("[deep](https://example.org/deep) | 2.0.0");
  expect(file).toContain("LGPL-2.1-or-later (approved)");
  expect(file).toContain("GNU LESSER GENERAL PUBLIC LICENSE");
});

test("parts of a Python wheel pass when their licences do, and tools that only built it don't count", () => {
  carry({ name: "graph", licenses: null }, { name: "both", licenses: [{ expression: "GPL-2.0-only OR MIT" }] },
    { name: "named", licenses: [{ license: { id: "ISC" } }] }, { name: "compiler", scope: "excluded", licenses: [{ expression: "GPL-3.0-only" }] });
  expect(check(root)).toEqual([]);
});

test("a file made from someone else's work is listed like a package, and has to be there", () => {
  put("notices/files.json", { "web/atlas.txt": { name: "Old atlas", version: "3", licence: "ISC", source: "https://example.org/atlas", note: "Redrawn.", texts: ["atlas.txt"] } });
  put("notices/atlas.txt", "ISC License\nCopyright Atlas");
  expect(write(root)).toEqual(["web/atlas.txt: listed in notices/files.json but missing"]);
  put("web/atlas.txt", "1 2 3");
  expect(write(root)).toEqual([]);
  expect(readFileSync(join(root, "THIRD_PARTY_NOTICES.md"), "utf8")).toContain("| [Old atlas](https://example.org/atlas) | 3 | ISC |");
  swap("notices/files.json", "ISC", "GPL-3.0-only");
  expect(check(root)).toContainEqual(expect.stringContaining("copyleft"));
});

test("one text used twice is printed once", () => {
  put("node_modules/app/LICENSE", "Shared terms\r\nof both  \r\n");
  put("node_modules/deep/LICENSE", "Shared terms\nof both");
  expect(write(root)).toEqual([]);
  expect(readFileSync(join(root, "THIRD_PARTY_NOTICES.md"), "utf8").split("Shared terms")).toHaveLength(2);
});

test("a text can't break out of its code block", () => {
  put("node_modules/app/LICENSE", "Terms\n```\n# Heading");
  write(root);
  expect(readFileSync(join(root, "THIRD_PARTY_NOTICES.md"), "utf8")).toContain("````text\nTerms\n```\n# Heading\n````");
});

describe("the check fails when", () => {
  const cases: [string, () => void, string][] = [
    ["the file is out of date", () => put("THIRD_PARTY_NOTICES.md", "old"), "out of date"],
    ["the file is missing", () => rmSync(join(root, "THIRD_PARTY_NOTICES.md")), "out of date"],
    ["a transitive licence isn't on the list", () => install("deep", "Custom-1.0"), "npm:deep: licence Custom-1.0"],
    ["a package states no licence", () => put("node_modules/app/package.json", { version: "1.0.0" }), "npm:app: licence not stated"],
    ["a shipped package is copyleft", () => install("deep", "GPL-3.0-only"), "npm:deep: GPL-3.0-only is copyleft"],
    ["a development package is copyleft", () => install("@tools/lint", "MPL-2.0"), "npm:@tools/lint: MPL-2.0 is copyleft"],
    ["a Python package is copyleft", () => pip("graph", "License-Expression: LGPL-3.0-or-later"), "pypi:graph: LGPL-3.0-or-later is copyleft"],
    ["a Python wheel lists a copyleft part", () => carry({ name: "deep", licenses: [{ expression: "GPL-3.0-only" }] }), "pypi:graph/deep: GPL-3.0-only is not approved"],
    ["a Python wheel lists a part without a licence", () => carry({ name: "libgcc", licenses: null }), "pypi:graph/libgcc: not stated is not approved"],
    ["a Python wheel carries libraries without a list", () => put(".venv/lib/python3.10/site-packages/graph-2.0.dist-info/RECORD", "graph.libs/libc.so,sha256=x,1\n"), "pypi:graph: the wheel carries libraries of others"],
    ["Python metadata is vague", () => pip("graph", "License: BSD\nClassifier: License :: OSI Approved :: BSD License"), "pypi:graph: licence not stated"],
    ["an approval names another part", () => swap("notices/approvals.toml", '"Engine"', '"Other"'), "bun/Engine: LGPL-2.1-or-later is copyleft"],
    ["an approval names another licence", () => swap("notices/approvals.toml", "LGPL-2.1", "LGPL-2.0"), "bun/Engine: LGPL-2.1-or-later is copyleft"],
    ["an npm licence text is missing", () => rmSync(join(root, "node_modules/deep/LICENSE")), "npm:deep: no licence text"],
    ["a Python licence text is missing", () => pip("graph", "License: MIT", ""), "pypi:graph: no licence text"],
    ["a container licence text is missing", () => rmSync(join(root, "notices/lgpl.txt")), "notices/lgpl.txt is missing"],
    ["an npm hash is missing", () => swap("bun.lock", ', "sha512-deep=="', ""), "npm:deep: no integrity hash"],
    ["an npm version is a range", () => swap("package.json", '"app":"1.0.0"', '"app":"^1.0.0"'), 'npm:app: package.json asks for "^1.0.0"'],
    ["a Python hash is missing", () => put("requirements.txt", "graph==2.0\n"), "pypi:graph: no integrity hash"],
    ["a Python version is a range", () => swap("requirements.txt", "==2.0", ">=2.0"), "pypi:graph: no pinned version"],
    ["a Python version is a wildcard", () => swap("requirements.txt", "==2.0", "==2.*"), "pypi:graph: no pinned version"],
    ["a container hash is missing", () => put("packaging/runtime.json", readFileSync(join(root, "packaging/runtime.json"), "utf8").replace(HASH, "")), "bun: no integrity hash for arm64"],
    ["another version is installed", () => install("app", "MIT", "1.0.1"), "npm:app: 1.0.1 is installed"],
    ["a package isn't installed", () => rmSync(join(root, "node_modules/deep"), { recursive: true }), "npm:deep: not installed"],
    ["Bun changed but nobody looked at its parts", () => swap("notices/parts.json", "1.0.0", "0.9.0"), "bun: notices/parts.json describes 0.9.0"],
    ["only some systems install a package", () => swap("bun.lock", '"deep@2.0.0", "", {}', '"deep@2.0.0", "", { "os": "darwin" }'), "npm:deep: only some systems"],
  ];
  test.each(cases)("%s", (_name, damage, message) => {
    damage();
    const problems = check(root);
    expect(problems.join("\n")).toContain(message);
  });
});

test("what is approved for the example stays in the example", () => {
  const line = `driver==2.0 --hash=sha256:${HASH}\n`;
  put("examples/django-lab/requirements.txt", line);
  expect(write(root)[0]).toBe("examples/django-lab/.venv: expected one Python environment there. examples/django-lab/README.md says how to make it");
  pip("driver", "License-Expression: LGPL-3.0-only", "LGPL", "examples/django-lab/");
  expect(write(root).join()).toContain("pypi:driver: LGPL-3.0-only is copyleft");
  const policy = readFileSync(join(root, "notices/approvals.toml"), "utf8");
  put("notices/approvals.toml", `${policy}\n[[approved]]\ncomponent = "pypi:driver"\ngroup = "example"\nlicences = ["LGPL-3.0-only"]\ncondition = "Unmodified"\n`);
  expect(write(root)).toEqual([]);
  const file = readFileSync(join(root, "THIRD_PARTY_NOTICES.md"), "utf8");
  expect(file.split("## Example project only")[1]).toContain("| 2.0 | LGPL-3.0-only (approved) |");
  // In the release step the same package is as forbidden as before.
  put("requirements.txt", `${readFileSync(join(root, "requirements.txt"), "utf8")}${line}`);
  pip("driver", "License-Expression: LGPL-3.0-only");
  expect(check(root).join()).toContain("pypi:driver: LGPL-3.0-only is copyleft");
});

test("a licence read by a person counts only for the text that person read", () => {
  pip("graph", "License: BSD", "Three clauses");
  const entry = (sha256: string) => put("notices/approvals.toml", `${readFileSync(join(root, "notices/approvals.toml"), "utf8").split("[[stated]]")[0]}
[[stated]]\npackage = "pypi:graph"\nlicence = "BSD-3-Clause"\nsha256 = "${sha256}"\nwhy = "Read"\n`);
  entry(digest("Three clauses"));
  expect(write(root)).toEqual([]);
  entry(digest("Four clauses"));
  expect(write(root).join()).toContain("licence text changed");
});

test("licence expressions follow AND, OR, WITH and brackets", () => {
  const kind = (expression?: string) => judge(expression, ["MIT", "Apache-2.0"], ["LGPL-2.1-only"]).kind;
  expect(kind("MIT")).toBe("allowed");
  expect(kind("GPL-2.0-only OR MIT")).toBe("allowed");
  expect(kind("GPL-2.0-only AND MIT")).toBe("copyleft");
  expect(kind("Apache-2.0 WITH LLVM-exception")).toBe("allowed");
  expect(kind("GPL-3.0-or-later WITH GCC-exception-3.1")).toBe("copyleft");
  expect(kind("LGPL-2.1-only AND MIT")).toBe("approved");
  expect(kind("(MIT OR GPL-2.0-only) AND LGPL-2.1-only")).toBe("approved");
  expect(kind("MIT AND (GPL-2.0-only OR Custom)")).toBe("copyleft");
  for (const broken of [undefined, "", "MIT AND", "(MIT", "MIT)", "MIT Apache-2.0", "OR MIT"]) expect(kind(broken)).toBe("unknown");
});
