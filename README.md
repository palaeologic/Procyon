# Procyon

**Procyon lets people search, explore and understand a knowledge graph, without a query language.** Every fact says where it comes from. Every calculated fact explains itself. And nobody can see, or work out, data they aren't allowed to see.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/explorer-dark.png">
  <img alt="Target 014 in the middle of a graph, linked to 25 receptors by dashed lines for calculated links. The panel on the right explains one of them: a recorded link, a definition that connects the two relationships, and the rule that was applied." src="docs/images/explorer.png">
</picture>

*The demo. All of its records are made up.*

> **Status:** version 0.1, not used in production yet. The parts below work and are tested, except the container image, which nobody has built or run so far. The [roadmap](docs/roadmap.md) says what is missing.

## What it does

- **Explore.** Start at any record and follow one relationship at a time. You see how many links there are before you load them, and always when something is left out. The same records and links are also there as a table.
- **Ask why.** For a calculated link, Procyon shows the recorded facts it follows from, the rule, and the versions. You can jump from there to those facts.
- **Ask questions**, from menus or in plain words, such as "Which targets have at least 14 receptors?". Procyon shows how it understood you before you trust the answer.
- **Look things up.** What a class or relationship means, which data you see and how fresh it is, how two records are connected, and what changed since the last version.
- **Save and share views.** A view keeps your steps and not the results. Whoever opens it sees only what their own access allows.

It works with any RDF data. Classes, relationships and their meaning come from your ontology, not from the code.

## Try it

You need [Bun](https://bun.sh) 1.5.0 and Python 3.10 or newer, on macOS or Linux.

```sh
git clone https://github.com/palaeologic/Procyon.git && cd Procyon
bun install --frozen-lockfile
python3 -m venv .venv
.venv/bin/pip install --require-hashes --no-deps -r requirements.txt
bun run demo:data
bun run demo
```

The terminal shows three sign-in links, for people with different access. Open the first one, then **Try Target 014**. The demo listens on your own computer only and refuses to start beside settings for real data.

## How it keeps data apart

An organisation publishes several graphs, and each reader may see some of them. Procyon settles who may see what **before** it searches. Every exact set of graphs has an index of its own, in a worker that never opens any other file. So counts, suggestions and paths can't give away what they were never given.

Conclusions are calculated when data is released, inside one graph and its ontology, never across two audiences.

[SECURITY.md](SECURITY.md) lists what Procyon protects, how each point is tested, and what it can't protect against.

## Read more

| | |
|---|---|
| [Architecture](docs/architecture.md) | How the parts fit together, and the decisions behind them |
| [Release](docs/release.md) | Publish your own data: configuration, rules, proofs, rollback |
| [Deploy](docs/deploy.md) | Run it for an organisation: settings, sign-in, access, backups |
| [Use it inside another platform](docs/host-integration.md) | Bring your own releases, permissions and sign-in |
| [Accessibility](docs/accessibility.md) | What works without a mouse, and what we haven't tried |
| [Performance](docs/performance.md) | Measurements, and how to repeat them |
| [Roadmap](docs/roadmap.md) | What may come next, and why live sources are a separate decision |
| [Contributing](CONTRIBUTING.md) | Set up, commands, and two firm rules about data |

## Licence

[MIT](LICENSE). [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) lists the code of others, and [docs/licences.md](docs/licences.md) says which licences we accept.
