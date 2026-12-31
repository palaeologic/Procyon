# Roadmap

What works today, what is missing, and what may come next. Nothing here is a promise.

## Works today

- **Data in**: RDF files of any common kind, tables from a spreadsheet, Django projects, GraphQL APIs, and PostgreSQL, MySQL, MariaDB and SQLite, as a checked snapshot or live
- **Exploring**: search, graph, table, map, paths of up to 20 links, saved and shared views, export, and the definitions on a canvas of their own
- **Questions**: from menus or in plain words, with counts, sums and averages in groups
- **Query languages**: SPARQL and GraphQL, in the app and for programs
- **Reasoning**: OWL 2 RL with a few documented differences and some of what lies beyond it, rules of your own, also across several sources, SWRL, contradictions, and "Why?" for every step
- **Publishing**: SHACL, proofs, rollback, quarantine, what changed since the version before, and change proposals as files
- **People**: sign-in with OpenID Connect, and access per graph with a file or your own permission service, or none at all

Questions in plain words are understood by a small set of rules in the browser, not by a language model. Whatever Procyon doesn't understand, it says, and the menus take over.

## Before anyone relies on it

1. **Build and run the container.** The recipe is checked, but no image has been built yet.
2. **Try MariaDB, and MySQL with real data.** MySQL 8 passes the same tests as PostgreSQL and SQLite with every change. Nobody has tried MariaDB yet. [Databases](databases.md#what-we-tested) says what was tested.
3. **Watch people use it.** Tests show that explaining a calculated link and finding a definition take at most 8 steps, and answering a question at most 12. How long people need, whether they get it right and how clear they find it can only be measured with people, and compared with the tools they use now.
4. **Try it with assistive technology.** See [Accessibility](accessibility.md#known-gaps).
5. **Register the vocabulary's namespace** at [w3id.org](https://w3id.org/). Until then its addresses lead nowhere.
6. **Ask someone outside the project** to look for ways around the separation of readers.

## Missing

What people who know large graph platforms may look for and not find:

- **One question across released and live data.** A server shows either checked releases or live databases, not both. See [below](#live-sources-and-their-limits).
- **Reasoning, SPARQL, GraphQL and history on live data.** They need a snapshot, which can [renew itself](databases.md) every few minutes.
- **Writing.** Procyon never changes data, neither its own nor that of a source.
- **Data larger than memory.** Released data has to fit into the memory of one computer. We measured 500,000 records ([performance](performance.md)).
- **A drawing of very large ontologies.** With more than 2,000 classes and links, **Definitions** has a search and details, but no tree and no picture.
- **Similarity, clusters and other graph algorithms**, and full-text search inside long documents.
- **An assistant** that turns free text into queries with a language model.
- **More databases**, such as Oracle, SQL Server or MongoDB.
- **All of OWL 2.** Procyon never makes up a record. "Every cell has some nucleus" counts where a definition asks for a nucleus, but it adds no link. [Reasoning](reasoning.md#what-procyon-does-with-owl-2) lists what is left out.

## Candidates

- **Notice changes at the source at once.** `bun run open` can look again every few minutes, and a server gets its new version from a [scheduled command](release.md#start-from-any-rdf-file). A database could say itself when something has changed.
- **An editor for mappings.** Today the mapping of a database is a file, and so is a steward's proposal. An editor could show the effect of a change before it is made.
- **A client library.** The exploration contract is typed and versioned, so a small one would do. Until then programs use SPARQL or GraphQL.
- **Saved questions** beside saved views.
- **Logo and colours** of your own, and other languages.

## Live sources and their limits

A live source answers from the database itself instead of a released file. It is always current and copies nothing. In return it can't keep the promises that a release keeps:

| Promise | With a release | With a live source |
|---|---|---|
| Checked before anyone sees it | Yes | No, only the mapping is |
| Rollback | Yes | No |
| Calculated facts with "Why?" | Yes | No |
| The same answer tomorrow | Yes | No, the data may have changed |
| Access per graph | By loading only those graphs | By asking only those databases |
| Hidden data leaves no trace | Not in memory | A database that others use too can be slower because of them |
| No credentials to a source | Yes | No, the server needs one that can read |

That is why every live fact is marked, and why a server shows one or the other. Often a more frequent release does the job. One of 500,000 records takes under four minutes.
