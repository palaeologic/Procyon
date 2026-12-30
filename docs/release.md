# Release

Release turns RDF files and an ontology into an immutable version that Explorer can serve. It runs offline, needs no credentials, and never contacts a source system.

```sh
python -m release publish demo/release-2.json --to .local/releases
```

One run reads the files, refuses anything outside the profile, validates with SHACL, calculates conclusions with their proofs, writes the files described in [contract/release.ts](../contract/release.ts), and only then switches one pointer. If any step fails, the live version stays exactly as it was.

It needs Python 3.10 to 3.14 on macOS or Linux, and a local disk for the release directory. Alpine and other systems built on musl don't work.

```sh
pip install --require-hashes --only-binary=:all: --no-deps -r requirements.txt
```

## Commands

| Command | What it does |
|---|---|
| `draft FILE… --into DIR` | Turn RDF files of any kind into the sources of a release. See [Start from any RDF file](#start-from-any-rdf-file) |
| `publish CONFIG` | Build, validate and activate a release |
| `check CONFIG` | Do everything except activate, and print a summary |
| `status` | Show the live release, up to two before it, and any late or quarantined graphs |
| `rollback` | Return to the previous release at once |
| `late GRAPH` | Mark a graph, and everything built from it, as overdue. `--clear` removes the marks |
| `quarantine GRAPH` | Stop anyone reading a graph and everything built from it, in every version. `--lift` ends it |
| `forget` | Delete every earlier version and keep only what is live |
| `verify` | Rebuild every graph from the released RDF and compare every byte |

Every command takes `--to DIR` for the release directory, which is `.local/releases` if left out. `publish` and `check` also take `--at TIME`, the release time in UTC, for builds that must be repeatable to the byte.

- **What a mark covers.** Conclusions are built from their record graphs and the ontology, and a record graph is built from its ontology. So a mark on an ontology covers everything that uses it, and a mark on one record graph covers all conclusions that rest on it.
- **`late` ends by itself** when the graph gets a new version, not when some other graph does. It stays after a rollback.
- **`quarantine` never ends by itself**, not even when the graph gets a new version or leaves the release.
- **`rollback` drops the release it leaves**, so a second rollback goes one step further back and never returns to a bad release. Its files stay on disk until the next `publish` or `forget`, because a server may still be reading them.
- **`forget` withdraws old content.** Readers with the history capability can compare a graph with the version before it. When an earlier version held something it should not have, publish the corrected version and then run `forget`. You can't roll back after that.
- **Marks and rollback don't wait for a running `publish`.** If the live release changes during a build, that build is refused and has to be run again.

Error messages name the file or graph, the check and how many statements failed. They never print a value, label or identifier from the data, because logs travel further than data should.

## Start from any RDF file

Release is strict, because a publisher should decide what readers see. An ontology straight out of an editor therefore fails many of its checks. `draft` decides for you and shows you the result:

```sh
python -m release draft my-ontology.owl more-data.ttl --into my-release
python -m release publish my-release/release.json
```

It reads Turtle, TriG, N-Triples, N-Quads, RDF/XML and JSON-LD, and recognises what is really inside an `.owl` file. For OWL/XML, functional or Manchester syntax and OBO, it says how to convert them. The new folder holds the ontology, the records, shapes, a policy and the configuration, all to be read and changed. `bun run open` uses the same step.

With `--to`, the same command also publishes the draft. You can run it every night, or every minute, each time with a new folder:

```sh
python -m release draft my-ontology.owl more-data.ttl --into draft-0231 --to releases
```

Only what is different reaches your readers. A graph that says the same as the live one keeps its version and its time. A graph that says something else gets the version that its source states, or one made from it if that isn't new, such as `1.0-2`. If nothing is different, the live release stays as it is. Give your files the same names every time: each graph gets its `id` from the name of its file, and access rules need that.

| In your files | In the draft |
|---|---|
| Several files with records | Each is a source of its own, with the name and version that the file gives itself, or else the name of the file. Conclusions rest on [all of them together](#conclusions-from-several-record-graphs). If there are more than 20, the last ones become one source |
| A file with definitions only | Part of the definitions, which all sources share |
| Classes with instances | Definitions, and the instances are the records |
| Classes without instances, or with very few | The classes are the records, with "Kind of" links between them. A restriction such as "part of some organ" becomes a link too. `--show instances` or `--show classes` decides otherwise |
| A class that an instance links to | A record, so that it can be on the graph |
| Classes and relationships that nobody declared | Declared, with names made from their addresses |
| Several names, texts or codes for one record | One of each is shown, also when several files describe the record: English or without a language first, `skos:prefLabel` before `rdfs:label`. The others stay as "Also called" or as a comment |
| A record without a name | It gets one from its address, and a note that says so |
| A link to something that no file describes | A record with a note, or a plain address if it looks like a web page |
| A blank node with a class of yours | A record such as "Measurement 1" |
| Other OWL statements about your classes | Passed on to Release |
| `owl:imports` | Never downloaded. The report says how many are missing |
| Text that could be an amino-acid or nucleotide sequence | Left out. `--policy FILE` uses a policy of yours instead |

The report counts what was left out and why, and never quotes any of it.

## Configuration

A release is described by one JSON file. Unknown fields are refused, so a typing mistake can't silently change who sees what.

```json
{
  "v": 1,
  "release": "demo-2",
  "mapping": "1.0",
  "namespaces": {
    "https://example.org/procyon/demo/id/": "",
    "https://example.org/procyon/demo/terms#": ""
  },
  "policy": "policy.json",
  "shapes": "shapes.ttl",
  "rules": ["subproperty", "subclass", "domain", "range", "chain"],
  "freshDays": 30,
  "graphs": [
    {
      "id": "definitions", "role": "ontology", "origin": "Definitions",
      "audience": "common", "version": "1", "sourceAt": "2026-12-28T09:00:00Z",
      "files": [{ "path": "ontology.ttl" }]
    },
    {
      "id": "set-a", "role": "records", "origin": "Record set A",
      "audience": "standard", "version": "2", "sourceAt": "2026-12-29T09:00:00Z",
      "ontology": "definitions",
      "files": [{ "path": "set-a.ttl" }],
      "conclusions": { "id": "set-a-calculated", "origin": "Calculated from Record set A" }
    }
  ]
}
```

- `audience` groups graphs that are released together. It never gives anyone access. That comes only from the access catalog or the host's permission service.
- A file may name its expected `sha256`. For TriG and N-Quads it may also name the `graph` to read, so a host can point at one dataset holding many named graphs.
- Turtle, TriG, N-Triples and N-Quads are accepted. `draft` converts other formats.
- `origin` is the name readers see. `id` and `version` hold up to 64 letters, digits, hyphens and underscores, and a `version` may also hold dots.
- `rules` lists the rules to switch on. [Reasoning](reasoning.md#switch-rules-on) has all of them. The ontology graph declares them, so changing the list changes the ontology and needs a new version of it.
- `ownRules`, in the entry of an ontology, names a text file with [rules of your own](reasoning.md#your-own-rules). They are part of that ontology graph.
- `mapping` is your own version number for the way records were turned into RDF. It is part of every fingerprint, so changing it changes every graph.
- `staleAt` is the release time plus `freshDays`.

### Conclusions from several record graphs

Give the data of each source a graph of its own. Then every fact names its source, and each source gets new versions at its own pace: a database every night, a published ontology twice a year. `conclusions` inside a record graph, as above, rest on that graph alone. To let a rule use facts of several graphs, give the conclusions an entry of their own:

```json
{ "id": "calculated", "role": "conclusions", "origin": "Calculated by Procyon", "from": ["lab", "immunology"] }
```

- **The record graphs need the same `audience` and the same `ontology`.** Each can be in one such list, and then has no `conclusions` of its own. A list holds 50 at most.
- **Only people who may read all of these graphs see the conclusions.** For everyone else there are none, not even those that rest on a single graph, because the missing ones would hint at the rest. If many people may read only one of the graphs, its conclusions are better off inside that graph.
- **A record may be in several graphs.** It is one record in Explorer, with the facts of all of them, and each fact names its own source. If the labels differ, that of the first graph by `id` is shown, and search finds the record by the others too.
- **To link to a record of another graph**, give that record a label in this graph as well. A graph that says no more than that isn't shown as a source of the record.
- **A statement in two graphs** counts once as a reason, and the explanation names the first of them.

### Versions

A graph whose content, `origin`, `sourceAt` or any other setting changed must get a new `version`. Release refuses it otherwise.

Conclusions get their version by themselves, from those of everything they rest on: `2+1` was calculated from version 2 of the records and version 1 of the ontology. With several record graphs, their versions come first, in the order of their `id`. If that is longer than 64 characters, a digest of 16 takes its place. If it isn't new although something is, for example when one source took the place of another, it gets a number: `2+1-2`. `sourceAt` is that of the record graph that was read last.

A graph that did not change keeps its version, release time, stale time and file, so its readers see no trace of an update to some other graph. If only its ontology changed, one digest in `requires` changes and nothing else.

In the manifest, `requires` names the exact versions that a graph rests on: for conclusions first the record graphs, in the order of their `id`, and then the ontology. The numbers in a proof run through them in that order: the facts and then the attributes of the first record graph, those of the next, and at the end the conclusions themselves.

Each manifest entry also keeps, in `before`, the entry of the version it replaced. "What changed" compares a graph with that version, and not with the previous release. Otherwise a release that only updated a hidden graph would empty the list of changes, and so give the hidden update away. The files of a replaced version stay for as long as some retained manifest names it.

## What a record graph may contain

| Statement | Becomes |
|---|---|
| `rdf:type` to a class in the ontology | The record's class, and a fact |
| `rdfs:label` or `skos:prefLabel` | Its label |
| `skos:notation` or `dcterms:identifier` | Its short code |
| `rdfs:comment`, `skos:definition` or `dcterms:description` | Its description |
| `skos:altLabel` | "Also called", another name. Search finds the record by it. There can be several |
| A relationship from the ontology, to another record | A link |
| A relationship from the ontology, to a literal | An attribute |
| `skos:exactMatch`, `skos:closeMatch` or `owl:sameAs` | A link. The two records are never merged |
| `procyon:uncertain` or `procyon:note` | A review note |

Anything else is refused. So is a blank node, and a link to a record that has no label in this same graph, because that would name something its readers may not know about.

- Every record needs a label. It may have one label, one code and one description, each plain text. Language tags on them are not kept.
- An attribute is plain text, with or without a language, or has an XSD datatype.
- No text may be longer than 4,096 characters.
- A record may have several classes. Explorer shows the narrowest one, or the first by identifier if several are equally narrow. A calculated class is shown if it is narrower than the recorded ones. Search, counts and questions find the record under each of its classes.
- `owl:differentFrom` says that two records are different things. It is a link too, and is accepted when the rule `contradictions` is switched on.
- No source may use IRIs that start with `urn:procyon:`. Release names its own nodes that way.

An ontology graph may contain classes, relationships, labels, descriptions, `rdfs:subClassOf`, `rdfs:subPropertyOf`, `rdfs:domain`, `rdfs:range` and `procyon:chainOf`. The same limits on labels and descriptions apply. An `rdfs:range` may also be an XSD datatype, which says that the relationship is an attribute. Most of what OWL can say beyond that is used when its rule is switched on, and [Reasoning](reasoning.md#what-procyon-does-with-owl-2) lists all of it. Everything else, such as statements about terms the ontology doesn't declare, is left out, and the summary says how many statements that was.

Release adds the standard terms to every ontology graph, with fixed labels and descriptions:

- `rdf:type`, `skos:altLabel` and the three kinds of match, always. Declaring them on first use would show readers that some graph they can't see had begun to use them.
- The other standard predicates in the paragraph above, when the ontology uses them.
- The rules that are switched on. A rule that needs a certain statement in the ontology, such as `transitive`, is declared if there is one.
- Each axiom with an expression, and each rule of your own, as a rule with a name and a sentence.

### Content that must never appear

The `policy` file lists predicate IRIs and text patterns that Procyon refuses to load. Release checks them against every statement, IRIs included, and Explorer checks them again before showing anything. A prohibited predicate may not be described in an ontology either. Release reads the patterns as Python regular expressions and Explorer as JavaScript ones, so use only syntax that means the same in both. Use the patterns for content that could hide inside a name, not only in a field of its own. The demo's policy, for example, refuses any run of eight or more capital letters that could be an amino-acid sequence. This is a second line of defence. The publisher must remove such content before it reaches Procyon.

### Review notes

Notes give a reader context. They are never treated as errors, and a note only ever describes the one graph it belongs to.

- **Repeated**: the source stated the same thing more than once. It is counted once. A record gets one such note, which names the linked record if one link was repeated, and otherwise says how many statements were.
- **Missing**: a SHACL shape with `sh:severity sh:Warning` and `sh:minCount` was not met. The note is the shape's own `sh:message`.
- **Uncertain**: the publisher added `procyon:uncertain`. State no link for an uncertain match.
- **Other**: the publisher added `procyon:note`.
- **Limit**: a chain of links goes on beyond the longest one that is calculated, or more would follow but only with an explanation that is too long.
- **Contradiction**: what is said about the record can't all be true according to the definitions. The note names the statements and the reason. [Reasoning](reasoning.md#contradictions) has an example.

The last two belong to the graph of conclusions. All others belong to the graph that was read.

### Shapes

The `shapes` file is Turtle or N-Triples and uses SHACL Core. SPARQL and JavaScript shapes and `owl:imports` are refused, because they could reach the network. Each ontology is validated alone, and each record graph together with its ontology, before anything is concluded. So a shape that asks for a class fails when that class would only be calculated, or when only another record graph states it.

Only a missing value can be a warning, and its shape needs one `sh:message`. Any other result stops the release, whatever its severity.

For large graphs, give each property a shape and a target of its own, as [demo/shapes.ttl](../demo/shapes.ttl) does. pySHACL then checks all records at once instead of one by one, which made the demo's shapes about three times faster.

## Reasoning

Each record graph is reasoned over alone, with its ontology, unless the configuration [brings several together](#conclusions-from-several-record-graphs). No conclusion ever combines two audiences, even for someone who may read both, so seeing a conclusion never says anything about data outside its own audience.

Release understands most of OWL 2 and rules of your own. [Reasoning](reasoning.md) says what follows from what, how to write a rule, and where the limits are. This section has what concerns the release itself.

These five rules need nothing but RDFS and `procyon:chainOf`:

| Rule | Concludes | From |
|---|---|---|
| `rule_subproperty` | a broader link | a link, and one or more "kind of" steps between relationships (rdfs5, rdfs7) |
| `rule_subclass` | a broader class | a recorded class, and one or more "kind of" steps between classes (rdfs9, rdfs11) |
| `rule_domain` | the class of a link's start | a link and the relationship's domain, with any "kind of" steps (rdfs2) |
| `rule_range` | the class of a link's end | a link and the relationship's range, with any "kind of" steps (rdfs3) |
| `rule_chain` | one summary link | two to four recorded links in a row, and `procyon:chainOf` |

- A statement the source already makes is not concluded again.
- Attributes are never concluded. Other rules than these five can use them as a reason.
- "Kind of" steps between relationships and classes are part of the domain and range rules, even when `subproperty` and `subclass` are switched off.
- With these five alone, every proof rests on original facts: the recorded links in order, then the definitions in order.
- With any other rule, a proof may also rest on conclusions of the same graph. Each of those has a proof of its own, so nothing is hidden, and every explanation ends at original facts. A proof never runs in a circle.
- One explanation is kept per conclusion: the one with the fewest steps in all, then the first rule that applies, then the fewest facts, then the first in identifier order. The same input always gives the same explanation. Switching on more rules never changes an explanation that these five give in one step.

### Why chains stop at four links

`procyon:chainOf` sums up a few links without saying that the relationship is transitive as a whole. For that there is `owl:TransitiveProperty`. Without a limit, a chain of *n* links produces about *n*²/2 conclusions, and explanations too long to check by eye. Four links keep both small. When a chain goes on, a note says so. A chain never visits the same record twice, so a circle of links ends. To connect two records without storing anything, use path search in Explorer, which looks up to 20 links away and reports an ordinary path, never a calculated fact.

### Fingerprints

A fingerprint is the SHA-256 of a short text, so anyone can recompute it. Lines end with a line feed except the last. A premise names its graph and that graph's version.

```
procyon-proof 1
reasoner 1.0
mapping 1.0
rule rule_subproperty
conclusion target014 recordedAssociation receptor008
premise set-a@2 target014 recordedReceptor receptor008
premise definitions@1 recordedReceptor rdfs_subPropertyOf recordedAssociation
```

The fingerprint of this text is `167f27872578213d622a8d35ff28b262388266e45993c14ae91daf3f7a191c4a`.

Two kinds of premise have more to say. An attribute ends with its value, datatype and language as JSON. A conclusion ends with its own fingerprint, so a fingerprint covers every step below it:

```
premise set-a@2 target014 batch ["7","integer",""]
premise set-a-calculated@2+1 target014 recordedAssociation receptor008 167f2787…
```

The version of the reasoner changes when the same facts and rules would give other conclusions or explanations. New kinds of rules alone don't change it.

## Identifiers

An IRI inside one of the configured `namespaces` becomes the namespace's prefix plus the rest of the IRI, if that gives 1 to 64 letters, digits, hyphens or underscores. Any other IRI becomes `x` and the first 22 characters of its SHA-256 in base64url. If one namespace lies inside another, the longer one counts. Standard terms have fixed identifiers, such as `rdf_type`. Two IRIs that would share an identifier stop the release. Readers with the capability `query` see the IRIs of the records they may read, so an IRI must never contain restricted information.

## Released RDF

Each graph is also written as sorted N-Quads under a name of its own, `urn:procyon:graph:<id>:<version>` unless the configuration gives an `iri`. It holds every statement that Explorer can show, so `verify` can rebuild the projection from the RDF alone. Labels are written as `rdfs:label`, codes as `dcterms:identifier` and descriptions as `dcterms:description`, whichever predicate the source used.

- **Notes.** A note from the publisher stays as it was stated. Each generated note becomes a `procyon:Note`, with the record as its `dcterms:subject`, a `procyon:reason` and the text as its `rdfs:comment`.
- **Statements.** A statement is named after its graph, version and identifiers, such as `urn:procyon:statement:set-a@2:target014:recordedReceptor:receptor008`. In a graph of conclusions each conclusion is described under that name with `rdf:subject`, `rdf:predicate` and `rdf:object`. The name of an attribute ends with `~` and the first 16 digits of the SHA-256 of its value, datatype and language, each on a line.
- **Proofs.** [PROV-O](https://www.w3.org/TR/prov-o/) records each one. The conclusion `prov:wasGeneratedBy` an activity named by its fingerprint, `urn:procyon:proof:<fingerprint>`. That activity `prov:used` its premises, and `rdf:_1`, `rdf:_2` and so on give their order. Its `prov:qualifiedAssociation` names the reasoner as the agent and the rule as the plan. A premise that is a conclusion itself is a statement that another proof generated.
- **Rules.** Each rule that isn't a standard one is a `prov:Plan` with its name, its sentence and a `procyon:ruleText`, such as `IF { ?x1 a <…TCell> . ?x1 <…expresses> <…CD4> } THEN { ?x1 a <…HelperTCell> }`. It is named after the SHA-256 of that text. `verify` reads these, so it needs neither the original OWL nor the file of rules.

The few terms of Procyon's own are described in [vocab/procyon.ttl](../vocab/procyon.ttl). Their namespace, `https://w3id.org/procyon/vocab#`, is proposed and not registered yet.

`verify` reads the RDF of every ontology and record graph, builds the projection again, repeats the reasoning, writes the RDF again, and compares all of it with the files. For a version that is only kept as `before`, it checks the digests. A graph of conclusions made by another version of the reasoner can't be repeated, and `verify` says so.

## Size and time

`python bench/release.py` publishes 500,000 records with 1,000,000 links between them, shaped like the demo, and then verifies the release. Measured with Python 3.13 on an 8-core Apple silicon laptop with 32 GB that was also doing other work:

| Step | Seconds | Peak memory |
|---|---|---|
| Read, screen and classify | 60 | 2.7 GB |
| Check the graph as a whole | 2 | 2.8 GB |
| Validate with SHACL | 83 | 3.1 GB |
| Calculate 1,063,372 conclusions | 12 | 2.8 GB |
| Write files | 46 | 2.9 GB |
| Other work | 11 | 2.6 GB |
| **`publish`, all steps** | **214** | **3.1 GB** |
| **`verify`** | **96** | **3.5 GB** |

The projection took 157 MB and the RDF 3.2 GB. Most of the RDF is proofs, at about 2.6 kB for each conclusion. Plan disk space for the live release, two earlier ones and the versions they replaced. Files that didn't change are stored once.
