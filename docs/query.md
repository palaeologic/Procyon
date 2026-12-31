# Ask with SPARQL and GraphQL

For people who know one of these languages, and for programs such as a notebook or another web application. Both ask the released data that the app shows, and only the part that you can see there. SPARQL also shows the addresses of records and graphs, which the app leaves out.

You need the capability `query` ([access](deploy.md#access)). For anyone else neither language is there. The same goes for a server that shows live databases, because both languages need released data.

- **In the app**, open **Query**. It has examples made from your own data, an editor that marks the line with a mistake, and the answer beside it. The records in an answer open in Explore. It is also there when you open files of your own with `bun run open`.
- **From a program**, send a request with a token. See [From a program](#from-a-program).

| | SPARQL | GraphQL |
|---|---|---|
| Good for | Counting, comparing, questions of any shape | Records with their attributes and links, ready to use in a program |
| Names things by | Address, such as `<https://example.org/lab/terms#Antibody>` | Short names made from the definitions, such as `antibodies` |
| Answers with | A table, yes or no, or a graph | JSON in the shape of the question |
| Covers | Every released statement, definitions and proofs included | Records with their attributes, links, notes and reasons |

The examples on this page use the [demo](../CONTRIBUTING.md#set-up). To try them, sign in as Reviewer and paste them into **Query**. A test runs each one and compares its answer with the one shown here.

## SPARQL

All graphs that you can see are asked together, so you don't need `FROM` or `GRAPH`. A statement that two of them make counts once.

```sparql
PREFIX : <https://example.org/procyon/demo/terms#>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>

SELECT ?name (COUNT(?receptor) AS ?receptors) {
  ?target a :Target ; rdfs:label ?name .
  OPTIONAL { ?target :recordedReceptor ?receptor }
}
GROUP BY ?target ?name
ORDER BY DESC(?receptors) ?name
LIMIT 3
```

```csv
name,receptors
Target 014,27
Target 006,14
Target 022,14
```

| To get | Write |
|---|---|
| The name of anything | `rdfs:label` |
| Its short code, its description | `dcterms:identifier`, `dcterms:description` |
| Its class, and all broader ones | `a` |
| Classes | `?x a rdfs:Class` |
| Attributes and links | `?x a rdf:Property` |
| Notes that the release step made | `?note a procyon:Note ; dcterms:subject ?record ; rdfs:comment ?text` |
| Notes from the publisher | `?record procyon:note ?text`, or `procyon:uncertain` for an open question |

`dcterms:` stands for `http://purl.org/dc/terms/` and `procyon:` for `https://w3id.org/procyon/vocab#`. [Released RDF](release.md#released-rdf) describes the rest.

### Recorded or calculated, and why

Each source is a graph of its own, and so is what was calculated from it:

```sparql
PREFIX : <https://example.org/procyon/demo/terms#>

SELECT ?graph (COUNT(*) AS ?links) {
  GRAPH ?graph { ?target :recordedAssociation ?receptor }
}
GROUP BY ?graph
ORDER BY ?graph
```

```csv
graph,links
urn:procyon:graph:set-a-calculated:2+1,189
urn:procyon:graph:set-b-calculated:1+1,4
```

The name of a graph holds its version and changes when that graph does. Don't write one into a program.

Every calculated statement leads to its proof: the rule, and the statements it rests on. A premise can be calculated too, and then has a proof of its own. `(prov:wasGeneratedBy/prov:used)+` follows them all.

```sparql
PREFIX : <https://example.org/procyon/demo/terms#>
PREFIX id: <https://example.org/procyon/demo/id/>
PREFIX prov: <http://www.w3.org/ns/prov#>
PREFIX rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>

SELECT ?rule ?premise {
  ?statement rdf:subject id:target014 ; rdf:predicate :recordedAssociation ; rdf:object id:receptor008 ;
    prov:wasGeneratedBy ?proof .
  ?proof prov:qualifiedAssociation/prov:hadPlan/rdfs:label ?rule ;
    prov:used ?premise .
}
ORDER BY ?premise
```

```csv
rule,premise
Broader relationship,urn:procyon:statement:definitions@1:recordedReceptor:rdfs_subPropertyOf:recordedAssociation
Broader relationship,urn:procyon:statement:set-a@2:target014:recordedReceptor:receptor008
```

### What Procyon doesn't do

- **Change anything.** `SELECT`, `ASK`, `CONSTRUCT` and `DESCRIBE` work. Every kind of update is refused. Change the data where it lives.
- **Ask another computer.** A query with `SERVICE` is refused.
- **Read a query from an address**, as in `GET /sparql?query=…`. Addresses end up in the logs of servers and proxies, and in the history of browsers. Many SPARQL tools have a setting for `POST`.
- **Merge the graphs of several `FROM` clauses.** Name one graph, or leave `FROM` out to ask all of them.

## GraphQL

```graphql
{
  targets(first: 2, search: "target 01") {
    total
    records {
      id
      label
      status
      includesAllele { records { label } }
    }
    next
  }
}
```

```json
{
  "targets": {
    "total": 10,
    "records": [
      { "id": "target010", "label": "Target 010", "status": ["Archived"], "includesAllele": { "records": [{ "label": "Allele 003" }] } },
      { "id": "target011", "label": "Target 011", "status": ["Draft"], "includesAllele": { "records": [{ "label": "Allele 006" }] } }
    ],
    "next": "…"
  }
}
```

- **Every list** has `total`, `records` and `next`. `first` says how many you want, up to 500. For the next page, repeat the question with `after` set to `next`. It works for 10 minutes. On the last page, `next` is empty.
- **An attribute is a list**, because a source can record several values.
- **Every record** has `id`, `label`, `code`, `description`, `type`, `className` and `notes`. `record(id: "…")` finds one, and `records` lists all of them.

### Names

The schema is made from the ontology, as far as you can see it. Each class that has records becomes a type such as `Target` and a list such as `targets`. Each attribute and link becomes a field.

- Names come from the identifiers in the ontology. Where an identifier says nothing, such as `CL_0000084`, the label is used instead.
- If an identifier starts with its class, such as `Antibody_clone`, the field is called `clone`, unless something else has that name.
- A link can be followed backwards. Its field starts with `inverse`.
- Records of a narrower class are in the lists of the broader ones too. Ask for what only they have with `... on`.
- A record can have several classes, for example when a rule found another one. It is in the list of each. Where a list holds several types, it has the type of the first of its classes that fits.

```graphql
{
  catalogueRecords(search: "allele 007") {
    records {
      className
      label
      ... on Allele {
        inverseIncludesAllele(first: 2) { total records { label } }
      }
    }
  }
}
```

```json
{
  "catalogueRecords": {
    "records": [{
      "className": "Allele",
      "label": "Allele 007",
      "inverseIncludesAllele": { "total": 3, "records": [{ "label": "Target 002" }, { "label": "Target 012" }] }
    }]
  }
}
```

The same ontology always gives the same names. To see them, ask for the schema itself. Tools for GraphQL do that for you, if you give them the address and the token.

```graphql
{
  __schema { queryType { fields { name } } }
}
```

```json
{
  "__schema": { "queryType": { "fields": [
    { "name": "record" }, { "name": "records" },
    { "name": "alleles" }, { "name": "antigenOrfs" }, { "name": "collections" }, { "name": "peptides" }, { "name": "receptors" },
    { "name": "catalogueRecords" }, { "name": "targets" }
  ] } }
}
```

### Conditions

`where` takes conditions on attributes and links. They must all hold. Conditions on the records at the other end go into a `where` of their own.

```graphql
{
  targets(where: {
    recordedOn: { from: "2026-06-01" }
    recordedReceptor: { atLeast: 14 }
    includesAllele: { where: { status: { is: "Recorded" } } }
  }) {
    records { label recordedOn recordedReceptor(first: 0) { total } }
  }
}
```

```json
{
  "targets": {
    "records": [
      { "label": "Target 006", "recordedOn": ["2026-09-08"], "recordedReceptor": { "total": 14 } },
      { "label": "Target 022", "recordedOn": ["2026-07-17"], "recordedReceptor": { "total": 14 } }
    ]
  }
}
```

| On | Conditions |
|---|---|
| Attributes | `is`, `contains`, `from`, `to`, and `present`, which is true or false |
| Links | Nothing, for at least one link: `{}`. Or `atLeast`, `none`, one `record` by its id, and `where` |

### Recorded or calculated, and why

`kind` keeps only recorded links (`Original`) or only calculated ones (`Calculated`). `links` gives each record together with the facts that link it, and `why` explains a calculated one. A premise can be calculated too, and then has a `why` of its own.

```graphql
{
  record(id: "target014") {
    label
    ... on Target {
      recordedAssociation(first: 1, kind: Calculated) {
        links {
          record { label }
          facts { why { rule premises { text source } } }
        }
      }
    }
  }
}
```

```json
{
  "record": {
    "label": "Target 014",
    "recordedAssociation": {
      "links": [{
        "record": { "label": "Receptor 001" },
        "facts": [{ "why": {
          "rule": "Broader relationship",
          "premises": [
            { "text": "Target 014 → Recorded receptor link → Receptor 001", "source": "Record set A" },
            { "text": "Recorded receptor link → Kind of → Recorded association", "source": "Definitions" }
          ]
        } }]
      }]
    }
  }
}
```

## From a program

A program needs a **token**. Open **Query** in the app and choose **Ask from a program**, then **Create a token**. You see it once.

- With it, a program asks as you, and gets what you can see at that moment. If your access changes, the next answer follows.
- It works for `/sparql` and `/graphql` only. It can't sign in, open saved views, or make another token.
- It is for programs that run outside a browser, such as a notebook or the server of another web application. A page on another site can't ask Procyon, because browsers only allow that where a site agrees, and Procyon never does.
- It ends after 8 hours, when you sign out, or when the server restarts. A session that ends by itself leaves your tokens working, so sign out if you want them gone.
- You can have five. One more ends the oldest.

**Keep it as secret as a password.** Whoever has it can read what you can read. Don't write it into a file, a notebook or an address. These commands keep it in a variable of one terminal window and out of its history. Type the first one, press Enter, paste the token and press Enter again. Nothing appears while you do that.

```sh
read -rs PROCYON_TOKEN && export PROCYON_TOKEN
```

```sh
printf 'Authorization: Bearer %s' "$PROCYON_TOKEN" | curl --header @- \
  --header 'Content-Type: application/sparql-query' --header 'Accept: text/csv' \
  --data-binary 'PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
SELECT ?class (COUNT(?record) AS ?records) { ?class a rdfs:Class . ?record a ?class } GROUP BY ?class ORDER BY DESC(?records) LIMIT 2' \
  https://explorer.example.org/sparql
```

```csv
class,records
https://example.org/procyon/demo/terms#Record,209
https://example.org/procyon/demo/terms#Receptor,123
```

The same from Python, with nothing but its standard library:

```python
import csv, json, os
from getpass import getpass
from io import TextIOWrapper
from urllib.request import Request, urlopen

TOKEN = os.environ.get("PROCYON_TOKEN") or getpass("Token: ")


def ask(path, question, sent, wanted):
    headers = {"Authorization": "Bearer " + TOKEN, "Content-Type": sent, "Accept": wanted}
    return urlopen(Request("https://explorer.example.org" + path, question.encode(), headers))


query = """
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
SELECT ?name { ?x a rdfs:Class ; rdfs:label ?name } ORDER BY ?name LIMIT 3
"""
with ask("/sparql", query, "application/sparql-query", "text/csv") as answer:
    for row in csv.DictReader(TextIOWrapper(answer, "utf-8")):
        print(row["name"])

query = "query Targets($after: String) { targets(first: 10, after: $after) { records { label } next } }"
names, after = [], None
while True:
    question = json.dumps({"query": query, "variables": {"after": after}})
    with ask("/graphql", question, "application/json", "application/json") as answer:
        page = json.load(answer)["data"]["targets"]
    names += [record["label"] for record in page["records"]]
    after = page["next"]
    if not after:
        break
print(len(names), "targets, the last one is", names[-1])
```

```text
Allele
Antigen ORF
Catalogue record
25 targets, the last one is Target 030
```

### What to send

| | `POST /sparql` | `POST /graphql` |
|---|---|---|
| `Content-Type` | `application/sparql-query` with the query as it is, or a form with a field `query` | `application/json`, with `query`, `variables` and `operationName` |
| `Accept`, for tables | `application/sparql-results+json` (default), `application/sparql-results+xml`, `text/csv` or `text/tab-separated-values` | `application/json` |
| `Accept`, for graphs | `text/turtle` (default) or `application/n-triples` | |

They follow the [SPARQL 1.1 Protocol](https://www.w3.org/TR/sparql11-protocol/) and [GraphQL over HTTP](https://graphql.github.io/graphql-over-http/), without `GET`.

### What comes back

| Status | Meaning |
|---|---|
| 200 | The whole answer. GraphQL also answers 200 when it refuses a question, with `errors` instead of `data`. Ask for `application/graphql-response+json` to get 400 in that case |
| 400 | There is a mistake in the question. The answer says what it is, and for SPARQL `line` and `column` |
| 401 | The token doesn't work any more |
| 405, 406, 415 | The request isn't as described above. The answer says what to change |
| 413 | The question is longer than 64 KB |
| 422 | The question took too long or too much memory, or its answer is too large |
| 503 | Too many questions at once, or your data is still being loaded. Ask again after as many seconds as `Retry-After` says |

**An answer is whole, or it doesn't come.** Nothing is ever cut off.

Do two answers fit together? SPARQL names the version of your data in the header `Procyon-Snapshot`, and GraphQL in `extensions.snapshot`. It is the same for both, and stays the same until something changes that you can see. When that happens, `after` stops working and the answer says so.

## Limits

| | SPARQL | GraphQL |
|---|---|---|
| Length of a question | 64 KB | 64 KB and 10,000 words |
| Time | 10 seconds, after waiting up to 15 seconds for its turn | 3 seconds |
| Memory | As much as the data itself takes, but at least 256 MB | |
| Answer | 100,000 rows and 32 MB | 100,000 values and 16 MB |
| At once | Two questions for each person, from the app and all their programs together | |

GraphQL works out before it starts how much a question could bring back at most. Lists inside lists multiply, so `first: 100` inside `first: 100` counts as 10,000 records. If that is too much, the answer says which list to shorten.

SPARQL loads your data when the first query comes, and lets go of it after five minutes without one. So the first answer takes longer, about 11 seconds for 100,000 records with their proofs. [Performance](performance.md#sparql-and-graphql) has more numbers.
