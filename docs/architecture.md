# Architecture

Procyon turns RDF into released versions that never change, and lets people search, explore and question them. This page says how the parts fit together, and why they are the way they are.

```mermaid
flowchart LR
  files[Spreadsheets, databases,<br>Django, GraphQL APIs] --> import[Import<br>RDF files]
  import --> release
  rdf[RDF files, ontology,<br>shapes and policy] --> release
  subgraph offline [Where your data is prepared]
    release[Release step<br>checks, reasons, writes]
  end
  release --> store[(Release directory<br>files that never change)]
  subgraph server [Explorer server]
    direction TB
    access[Access<br>who may read which graphs] --> pool[One worker and one index<br>per exact set of graphs]
  end
  store --> pool
  provider[Sign-in provider] --> access
  permissions[Access catalog or<br>permission service] --> access
  pool --> browser[Browser<br>graph, table, map, reasons]
  databases[(Live databases)] -.-> live[Live answers<br>instead of a release]
  live -.-> browser
```

| Part | Code | What it does |
|---|---|---|
| Import | [sources/](../sources), [integrations/django/](../integrations/django) | Turns tables, databases, GraphQL APIs and Django projects into RDF files. The Django part runs inside the other project and depends on nothing but Django |
| Release | [release/](../release), Python | Reads RDF and an ontology, refuses what doesn't fit, validates with SHACL, calculates conclusions, writes a version and makes it live |
| Reasoner | [release/reasoner.py](../release/reasoner.py), [release/owl.py](../release/owl.py), [release/typical.py](../release/typical.py), [release/rules.py](../release/rules.py), [release/derive.py](../release/derive.py) | Turns OWL, what follows from "some", and people's own rules into one kind of rule, and calculates conclusions with their proofs |
| Contracts | [contract/](../contract) | The three agreements between the parts: exploration, release format, and sessions with access |
| Engine | [engine/](../engine) | Answers questions about one exact set of graphs. It has no idea who is asking |
| Live engine | [sources/sql/live.ts](../sources/sql/live.ts) | Answers the same questions with SQL, from databases as they are now |
| Server | [server/](../server) | Signs people in, checks access, picks the worker, and limits what one person can use |
| Interface | [web/](../web) | The app. It gets all its data through the exploration contract |

Explorer reads released files only, unless a server is started for live databases instead. Every import is a step of its own before the release, so only that step ever needs a password.

## One question, step by step

1. The browser sends a short, typed request, such as "the links of this record along this relationship, at most 25". There is no field for a query, a graph or a dataset.
2. The server finds the session, asks who may read what, and works out the exact graphs this person may read now. A grant counts only if the person may also read everything that the graph rests on.
3. It passes the request to the worker for exactly that set of graphs.
4. The worker checks the request and answers from its index, within limits on time, steps and size. If the person leaves, it stops.
5. The server checks access again. If it changed in the meantime, nobody gets the answer.
6. Every answer names the data version and says whether it is complete. If not, it says why, and how to go on.

## Decisions

### Restrict first, then search

The question of what someone may see is settled before a search begins, by choosing the index and not by filtering results. Each exact set of graphs has an index of its own, in a worker of its own, which opens only the files of those graphs. Hidden data isn't in its memory. So counts, suggestions, paths and error messages can't reveal it, and a mistake in one operation can't either.

It costs memory: people with ten different sets of graphs need ten indexes. For the usual handful of audiences that is a good trade. A server keeps at most 16, and drops one that nobody has used for ten minutes.

**Missing or hidden?** What the source lacks is shown as a note. What a person may not see leaves no trace. An identifier grants nothing: a hidden one and an invented one get the same answer, in the same time as far as we can measure ([performance](performance.md#hidden-or-invented)).

### An index in memory instead of a graph store

Oxigraph and Apache Jena Fuseki were the candidates. Procyon uses neither to serve readers, because it needs little of what they are good at and a lot of what they don't do:

- **The operations are few and known**: search, follow a relationship, count, find a path, match a pattern. Each is a short loop over sorted columns.
- **Separation is the main promise.** With a store, every query must be limited to the right graphs, and counts and search need another index beside it anyway. A worker that never loaded a graph can't leak it.
- **Released data never changes**, so there is nothing to update, lock or keep in step.
- **It is fast enough with room to spare.** With 500,000 records and 2.3 million facts, 95% of the 500-neighbour expansions take less than 30 ms with 50 people asking at once. The index is ready in under 3 seconds and takes about 230 MB.

The limit: everything has to fit in memory. The engine sits behind the exploration contract, so a store can replace it if data outgrows one computer. Oxigraph still has two jobs: it parses RDF in the release step, and it answers SPARQL for those who may ask in it.

### Query languages for those who know them

Most people never need one. Questions with several conditions use a typed pattern with fixed limits, and there is nothing in it to parse, restrict or get wrong.

SPARQL and GraphQL need a capability of their own, `query`. They reach exactly the reader's graphs and only read. SPARQL runs in a process for each exact set of graphs, which can be ended when a query takes too long. GraphQL uses the reader's own index, and its cost is counted before it runs. [Ask with SPARQL and GraphQL](query.md) has the details.

### A live database instead of a release, never both

A live source can't be checked, rolled back or explained ([roadmap](roadmap.md#live-sources-and-their-limits)). Mixed with released facts, it would weaken what those promise. So a server shows one or the other, and everything live says so. The same access rules apply: each database is one graph, and nobody hears of one they may not read.

### Reasoning during release, inside one audience

Conclusions are calculated once, when data is released. Explorer only reads them, together with their proof.

**A calculated fact is visible only to those who may see all of its evidence.** Conclusions form a graph of their own, which requires the record graphs and the ontology behind them. That is one record graph, or several of the same audience, so that a rule can bring a database and an ontology together while each keeps its own name and versions. No conclusion ever combines two audiences.

This has a price. A conclusion that would need two audiences isn't drawn, even for someone who may read both. And whoever may read only one of several graphs sees none of their joint conclusions, not even those that rest on that graph alone. If only some of them appeared, the missing ones would become a hint.

Everything that an ontology or a rule file says becomes the same small form: if some facts hold, then one more does. That covers most of OWL 2 RL, SWRL and people's own rules, with one evaluator and one way to explain. A conclusion may rest on earlier ones, and each has a "Why?" of its own. Records are never merged and never made up. [Reasoning](reasoning.md) says what that leaves out.

### Chains of links: calculated or looked up?

Links in a row can be summed up in two ways, for different purposes:

| | Calculated during release | Path found when asked |
|---|---|---|
| Example | "Contained in", summed up from up to four "part of" links | How are these two records connected? |
| Declared by | The ontology, for one relationship | Nobody. It follows any links |
| Limit | Four links for `procyon:chainOf`, more for a transitive relationship, with a note where a chain goes on | 20 links and a fixed amount of work |
| Result | A calculated fact with a proof | A list of recorded links. Never a new fact |
| Costs | Space: up to three conclusions for each record in a chain | Time, for each question |
| Good for | A relationship with a settled meaning that people search and count | Discovery |

A longer limit would make explanations too long to check, and the number of conclusions grows with it.

### History belongs to each graph

"What changed" compares a graph with the version it replaced, not with the previous release. Otherwise a release that only updated a hidden graph would empty everyone's list of changes, and so announce itself.

For the same reason a graph that didn't change keeps its version, times and file when others are released, and readers never see the name or number of a release.

### Explanations that stay the same

An explanation names the rule, the original facts in order, and the versions of the data, mapping and reasoner. Its fingerprint is the SHA-256 of exactly that, in a readable form that anyone can recompute. The same input gives the same explanation, byte for byte. [Release](release.md#reasoning) has the rules for choosing between several possible proofs.

### Same thing or similar thing?

`owl:sameAs`, `skos:exactMatch` and `skos:closeMatch` appear as links between two records. Records are never merged, because a wrong merge can't be seen afterwards. A match that isn't settled doesn't become a link. It is a note on the record.

### When something fails

- A release goes live by replacing one small file, after everything it needs is written and checked. A failed one changes nothing.
- The server builds the new index beside the old one and switches when it is ready. If a file is missing, damaged or not approved, the last good version stays and is marked as out of date for the people it concerns.
- A question that reaches a limit says so. Nothing is ever cut off silently.
- If access can't be confirmed, no data is sent. The browser removes what is on screen when it can't confirm access for three minutes.

### Two canvases drawn by hand

Cytoscape.js 3.33.4 draws the graph. The layouts are our own and small: neighbours sit on rings around a record, and nothing that already has a place moves when more arrives. General layout engines rearrange everything, which makes people lose their place. A new record takes a place where its link can be followed from end to end. A link that runs under another record would look like two. That works for up to about 30 records around one, and beyond that they gather as close as they can.

One graph holds up to 2,000 records. That is as many as we measured to stay quick, and more than anyone can read.

**Definitions** draws its classes with ordinary page elements, so each of them is a button. Several arrangements compete, and the one that fits the window best wins. Up to 100 classes are all drawn. Of more, the page draws the 40 with the most records, or what is around the selected one, and says so.

## What is kept, and for how long

| What | Where | How long |
|---|---|---|
| Released graphs, with two earlier releases | Release directory | Until replaced by newer ones |
| Index of labels, identifiers and links | Memory of one worker | Until its version is replaced, or ten minutes after the last use |
| Results of a few recent searches | The same worker, so only people with the same graphs share them | 60 seconds |
| Sessions: issuer, subject and end | Memory of the server | 60 minutes, or as set |
| Answer of a permission service | Memory of the server | 5 seconds |
| Tokens for programs: issuer, subject and end | Memory of the server | 8 hours, or until the owner signs out |
| Released RDF for SPARQL | Memory of its process | Five minutes after the last query |
| Files opened with `bun run open` | A private temporary folder | Until the command ends |
| Saved views: steps, positions, a digest of the owner | PostgreSQL | Until deleted |
| Light or dark | The reader's browser | Until changed |

Nothing else is stored. Saved views hold no labels, counts, results or access. Whoever opens one gets their own answer.

Removed access works with the next request, or up to 5 seconds later with a permission service. A page that only sits there asks again every minute.

## Where we depart from the usual stack

| Instead of | Procyon uses | Because |
|---|---|---|
| Oxigraph or Fuseki to serve readers | Its own index in memory | See [above](#an-index-in-memory-instead-of-a-graph-store) |
| axe-core for accessibility checks | IBM's accessibility-checker-engine | axe-core is under MPL 2.0, and copyleft needs approval first |
| A Linux base image for the container | An image that starts empty | No shell, package manager or GPL distribution inside |

## Names

IRIs of records reach only readers with the capability `query`. Inside Procyon each gets a short identifier, made from its namespace or from a digest ([Release](release.md#identifiers)). Names of graphs, their kind, audience and version come from the manifest, never from the text of an IRI.

Procyon prefers standard vocabularies: RDFS, SKOS, Dublin Core, SHACL and PROV-O. It adds a few terms for what they lack, in [vocab/procyon.ttl](../vocab/procyon.ttl). Their namespace, `https://w3id.org/procyon/vocab#`, is **proposed but not registered yet**. That takes a pull request to [w3id.org](https://w3id.org/) by the project owner.
