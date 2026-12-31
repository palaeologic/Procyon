# Procyon

**Procyon shows your data as a graph, answers questions about it, and says why each answer holds.** It opens ontologies, spreadsheets, databases, Django projects and GraphQL APIs. You need no query language, and you can use one if you like. An organisation can publish data with it and decide who sees which part.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/explorer-dark.png">
  <img alt="A graph around the record Naive CD4 T cell. Solid lines lead to what was recorded, such as CD28 and the thymus, and dashed lines to what was calculated. A list on the left holds everything on the graph, by class. The panel on the right explains why the cell expresses the marker CD4: it is the same as a molecule in the ontology, and a rule connects the two." src="docs/images/explorer.png">
</picture>

*The [example lab](examples/django-lab), opened together with a small [ontology of the immune system](examples/immunology.ttl). The lab and its records are made up.*

> **Status:** version 0.1, not used in production yet. What this page describes works and is tested, with the exceptions that the [roadmap](docs/roadmap.md#before-anyone-relies-on-it) lists. The container image, for example, has not been built or run so far.

## Set it up

You need [Bun](https://bun.sh) 1.5.0 and Python 3.10 or newer, on macOS or Linux.

```sh
git clone https://github.com/palaeologic/Procyon.git && cd Procyon
bun install --frozen-lockfile
python3 -m venv .venv
.venv/bin/pip install --require-hashes --no-deps -r requirements.txt
```

## Open your own data

One command opens it on your own computer. The terminal shows a link that works once. Nobody else can see your data, nothing is sent anywhere, and when you press Ctrl+C nothing is kept.

| You have | Command | Read more |
|---|---|---|
| An ontology, or any RDF file | `bun run open my-ontology.owl` | [What becomes of it](docs/release.md#start-from-any-rdf-file) |
| Tables from a spreadsheet | `bun run open cells.csv markers.csv` | Columns that name rows of another table become links |
| A Django project | `python manage.py procyon_export lab --output lab.nt`, then `bun run open lab.nt` | [Django](docs/django.md) |
| A GraphQL API, for example one made with Graphene | `bun run open https://lab.example.org/graphql` | [GraphQL API](docs/graphql-import.md) |
| A database | `bun run open postgres://reader@localhost/lab` | [Databases](docs/databases.md) |
| A database that changes all the time | `bun run open --live postgres://reader@localhost/lab` | [Live databases](docs/databases.md) |

Several of these can go into one command. With `--every 5m` at the end, Procyon reads them again every five minutes, and the page tells you when there is something new. It only ever reads, and databases make sure of that themselves. Fields whose names sound private, such as `password_hash`, [stay out](docs/private-fields.md).

Nothing of your own at hand? Try a small ontology about the immune system with `bun run open examples/immunology.ttl`, or the [example lab](examples/django-lab) with Django, PostgreSQL and Graphene.

## What you can do with it

- **Explore.** Search for a record or open a class, and follow one relationship at a time. You see how many links there are before you load them, and always when something is left out. A list beside the graph holds everything on it, and the same records and links are also there as a table.
- **Ask why.** Procyon works out what follows from your data and your ontology, with [most of what OWL 2 can say](docs/reasoning.md) and [rules of your own](docs/reasoning.md#your-own-rules). Every calculated fact shows the facts and the rule behind it, step by step down to what somebody recorded. It also points out contradictions.
- **Bring sources together.** A database, a spreadsheet and an ontology become one graph, and [a rule can connect](docs/reasoning.md#rules-across-sources) what means the same. Every fact still names the source it comes from.
- **Ask questions**, from menus or in plain words, such as "How many samples per cell type?". Procyon shows how it understood you before you trust the answer. You can [count, add up and compare](docs/ask.md#count-and-compare), and open the records behind every number.
- **Connect two records** by the shortest path, up to 20 links long.
- **See where things are.** Records with coordinates appear on a [map](docs/ask.md#the-map) that loads nothing from outside.
- **Query it** with [SPARQL or GraphQL](docs/query.md), in an editor with examples from your own data, or from a program.
- **Look things up.** What a class or relationship means and how it fits in, on a canvas of its own. Where a fact comes from, how fresh it is, and what changed since the last version.
- **Save and share views.** A view keeps your steps and not the results. Whoever opens it sees only what their own access allows.

Classes, relationships and their meaning come from your data and not from the code, so it works for any subject.

## Try the demo

It shows what several people with different access see.

```sh
bun run demo:data
bun run demo
```

The terminal shows three sign-in links. Open the first one, then **Try Target 014**.

## Publish it for others

For an organisation, data goes through a [release step](docs/release.md) that checks it, calculates conclusions with their proofs, and can be rolled back. A [server](docs/deploy.md) signs people in through your own identity provider.

Without access rules, everyone who signs in sees everything. With them, Procyon settles who may see what **before** it searches: every exact set of graphs has an index of its own, in a worker that never opens any other file. So counts, suggestions and paths can't give away what they were never given. [SECURITY.md](SECURITY.md) lists what Procyon protects, how each point is tested, and what it can't protect against.

## Read more

| | |
|---|---|
| [Explore and ask](docs/ask.md) | For everyone who uses it: the graph, questions, numbers, paths and the map |
| [SPARQL and GraphQL](docs/query.md) | For people who know them, and for programs |
| [Reasoning](docs/reasoning.md) | What Procyon does with OWL 2, your own rules, contradictions |
| [Django](docs/django.md), [GraphQL APIs](docs/graphql-import.md), [databases](docs/databases.md) | Bring your data in |
| [Release](docs/release.md) | Publish data: configuration, proofs, rollback |
| [Deploy](docs/deploy.md) | Run it for an organisation: settings, sign-in, access, backups |
| [Use it inside another platform](docs/host-integration.md) | Bring your own releases, permissions and sign-in |
| [Architecture](docs/architecture.md) | How the parts fit together, and the decisions behind them |
| [Accessibility](docs/accessibility.md), [performance](docs/performance.md) | What we measured, and what we haven't tried |
| [Roadmap](docs/roadmap.md) | What is missing, and what may come next |
| [Contributing](CONTRIBUTING.md) | Set up, commands, and two firm rules about data |

## Licence

[MIT](LICENSE). [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) lists the code of others, and [docs/licences.md](docs/licences.md) says which licences we accept.
