# Contributing

Thank you for helping. For anything larger than a small fix, open an issue first, so that we can agree on the idea before you spend time on it. Report security problems privately, as [SECURITY.md](SECURITY.md) explains.

## Two firm rules

1. **No confidential data.** This repository is public, and so is its whole history. Use only the synthetic data in `demo/` or data that you invent. That also applies to issues, screenshots, logs, test names and commit messages. Use `example.org` for addresses. Don't write the names of companies, people, projects or internal servers.
2. **No amino-acid or nucleotide sequences**, not even invented ones.

If something slipped in, don't just delete it in a new commit, because the old one keeps it. Tell the maintainers privately.

## Set up

You need [Bun](https://bun.sh) 1.5.0, Python 3.10 or newer, and Google Chrome for the browser tests.

```sh
bun install --frozen-lockfile
python3 -m venv .venv
.venv/bin/pip install --require-hashes --no-deps -r requirements.txt
bun run demo:data
bun run demo
```

`requirements.txt` lists every package with its digest, so `--no-deps` leaves nothing out. The demo prints one-time sign-in links on the console and listens on `http://127.0.0.1:8061`.

Everything that these commands create is in folders that Git ignores: `node_modules/`, `.venv/`, `dist/` and `.local/`.

## Commands

The `python` commands need the environment from above: `. .venv/bin/activate`.

| Command | What it does |
|---|---|
| `bun run demo:data` | Publishes both releases of the synthetic demo |
| `bun run demo` | Builds the app and starts the demo |
| `bun run open FILE…` | Builds the app and opens your own files or databases |
| `bun run import SOURCE… --to FILE.nt` | Writes what a database, an API or tables hold as one RDF file |
| `bun run build` | Writes the app and the server to `dist/` |
| `bun run check` | Checks the types |
| `bun run lint` | Checks the code style |
| `bun run test` | Runs the unit and integration tests. Run `demo:data` first |
| `bun run test:e2e` | Runs the browser tests with the installed Google Chrome. Run `build` and `demo:data` first |
| `python -m unittest discover -s release/tests -t .` | Tests the release step |
| `python packaging/test_prepare.py` | Tests the container recipe |
| `bun run notices` | Writes `THIRD_PARTY_NOTICES.md` |
| `bun run notices --check` | Checks licences, pinned versions and that file. Needs Python 3.10 in `.venv`, and the environment of the [Django example](examples/django-lab#1-set-it-up) |
| `sh examples/django-lab/test.sh` | Tests the Django export, the example lab, and reading its API. Set up the example first |
| `sh scripts/secrets.sh` | Searches the whole history for secrets |
| `sh packaging/ci/postgres.sh bun test tests/views.test.ts tests/live.test.ts sources` | Tests saved views and databases against a throwaway PostgreSQL. Needs PostgreSQL's programs and `openssl` |
| `sh examples/django-lab/test.sh` | Tests the Django export and the example lab. With `sh packaging/ci/postgres.sh` in front, on PostgreSQL |
| `docker compose config --quiet` | Checks the Compose file |

Continuous integration runs all of them on every pull request, without secrets.

## Conventions

- **Small and plain.** Prefer the shortest code that is easy to read. Add an abstraction when a second use needs it, not before.
- **Comments say why**, not what. Public types in `contract/` say what a value means to whoever reads it.
- **Text in the interface and the documents** is short, plain English for a reader who is new to the project. Say what happened and what to do next.
- **Errors never quote data.** Name the file or the check that failed. Logs travel further than data should.
- **Test behaviour**, above all what must not happen. A change to access, search, counts, paths or saved views needs a test that hidden data leaves no trace.
- **The contract has a version.** A change in `contract/` that an existing release, host or saved view would not understand needs a new version number.
- **Dependencies** are pinned to one version with a digest. Ask before you add one. [docs/licences.md](docs/licences.md) lists what is allowed.
- **Commits** are small, work on their own, and say in one sentence what they change. By contributing you agree that your work is under the [MIT License](LICENSE).
