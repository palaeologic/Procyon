# Licences

Procyon is under the [MIT License](../LICENSE). This page says which licences the code of others may have, and how to add a dependency. [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) lists everything in use, with the full texts.

## Policy

1. **Permissive licences are fine**: MIT, BSD, Apache-2.0, ISC, Zlib, PSF and similar. The exact list is `allowed` in [notices/approvals.toml](../notices/approvals.toml).
2. **Copyleft needs the project owner's approval first**, for development tools too. That covers GPL, LGPL, AGPL, MPL, EPL, CC BY-SA and licences like them.
3. **Every dependency is pinned** to one version with a digest, and its licence text is on file.

`bun run notices --check` tests all three, and continuous integration runs it on every change.

## Approved copyleft

| Component | Licence | Condition |
|---|---|---|
| WebKit and TinyCC inside Bun | LGPL 2.0 and 2.1, or later | Bun stays unmodified. Notices and source instructions come with it |
| cssparser, cssparser-macros, selectors, dtoa-short and Mozilla's root certificates inside Bun | MPL 2.0 | Bun stays unmodified. The notices link to the source of these files |
| libgcc_s and libstdc++ in the container recipe | GPL 3.0 or later, with the GCC Runtime Library Exception 3.1 | The files stay unmodified. Notices and source instructions come with them |
| psycopg, for the Django example and its tests only | LGPL 3.0 | It stays unmodified. Whoever tries the example installs it from PyPI. Procyon never contains it |
| text-unidecode, for the Django example and its tests only | Artistic License 1.0 or GPL 2.0 or later | The same |

Nothing else is approved. MPL 2.0 covers single files, so Procyon's own code stays under MIT. Whoever passes on Bun has to say where the source of those files is. [packaging/README.md](../packaging/README.md#sources-and-how-to-relink) has the source instructions.

## The Django example

[examples/django-lab](../examples/django-lab) has a `requirements.txt` and an environment of its own. The check reads both and lists them under "Example project only". An approval with `group = "example"` counts there and nowhere else.

- **psycopg comes without `psycopg-binary`**, which carries further libraries that nobody has approved. It uses the PostgreSQL library of your computer instead.
- **setuptools stays at 70.3.0.** It turns `promise`, which only exists as source, into a package. Every later version up to 84.2.1 carries `autocommand`, which is under LGPL 3.0. That is also why `promise` has a file of its own: left alone, pip would download the newest setuptools to build it.

## What the check doesn't cover

- **Programs you already have**, such as Python itself, Git, Docker, a browser, PostgreSQL, and what GitHub installs on its machines. Procyon neither ships nor installs them.
- **Tools that continuous integration downloads**, which are pinned in the file that uses them: gitleaks 8.30.1, `actions/checkout` and `actions/setup-python`. All three are under MIT.
- **Parts of Bun that never run in the server**, such as its linter and formatter. Bun's list names what they are derived from, with a link to each project. The notices include that list. The full texts are there for the libraries Bun links, the code its runtime derives from, and the Rust crates.

## Add a dependency

First ask whether you need it. A few lines of our own are often better than a package that someone has to watch for years.

**npm.** Add it with an exact version: `bun add --exact NAME`, or `bun add --exact --dev NAME` for a development tool. Then run `bun run notices`.

**Python.** Add one line for the package, and one for each package it needs, to `requirements.txt`: `name==1.2.3 --hash=sha256:…`. Take the digest of the wheel from its page on PyPI. Install with Python 3.10, then run `bun run notices`.

Read what the command reports:

| Message | What to do |
|---|---|
| `licence … is not on the allow list` | If it is permissive, propose adding its [SPDX identifier](https://spdx.org/licenses/) to `allowed` and say why. Otherwise look for another package |
| `licence not stated is not on the allow list` | Read the licence text. Add a `[[stated]]` entry with the licence, the reason, and the SHA-256 that the message gives |
| `no licence text found` | Find the text in the project's own repository. Save it under `notices/` and add a `[[supplied]]` entry |
| `only some systems install it` | The same `[[supplied]]` entry, so that the result is equal on every computer |
| `… is copyleft and has no recorded approval` | Stop, and ask the owner. Only he adds an `[[approved]]` entry |

A package may also carry code of others that its metadata doesn't mention. Search its published files for "copyright" and "license". If you find something, add it to [notices/parts.json](../notices/parts.json), as we did for `cytoscape`.

**A file made from someone else's work**, such as the outline of the world in `web/world.txt`, goes into [notices/files.json](../notices/files.json) with its licence and the script that made it.

Commit `THIRD_PARTY_NOTICES.md` together with the change.

## Updating Bun

Bun carries much more than its package metadata says, so the check fails after an update until someone has looked again.

1. Change the version in `package.json`, `.bun-version`, `packaging/runtime.json` and `.github/actions/setup/action.yml`, with the digests from Bun's release page.
2. Replace `notices/bun/LICENSE.md` with Bun's `LICENSE.md` of that version, and look at what changed.
3. Compare the versions in Bun's `scripts/build/deps/` and `Cargo.lock` with `notices/parts.json`. Look up the licence of each new Rust crate on crates.io. We used the symbols in Bun's `-profile` build to see which crates are really linked.
4. Update the texts in `notices/bun/`, the table in `packaging/README.md`, and the version in `notices/parts.json`.
5. Run `bun run notices`.
