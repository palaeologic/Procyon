# Release

Release turns RDF files and an ontology into an immutable version that Explorer can serve. It runs offline, needs no credentials, and never contacts a source system.

```sh
python -m release publish demo/release-2.json --to .local/releases
```

One run reads the files, refuses anything outside the profile, validates with SHACL, calculates conclusions with their proofs, writes the files described in [contract/release.ts](../contract/release.ts), and only then switches one pointer. If any step fails, the live version stays exactly as it was.

## Commands

| Command | What it does |
|---|---|
| `publish CONFIG` | Build, validate and activate a release |
| `check CONFIG` | Do everything except activate, and print a summary |
| `status` | Show the live release, the two before it, and any late or quarantined graphs |
| `rollback` | Return to the previous release at once |
| `late GRAPH` | Mark a graph, and everything calculated from it, as overdue. `--clear` removes the marks |
| `quarantine GRAPH` | Stop anyone reading a graph and its conclusions, in every version. `--lift` ends it |
| `verify` | Rebuild the projection from the released RDF and compare every byte |

Every command takes `--to DIR` for the release directory. `publish` also takes `--at TIME`, for builds that must be repeatable to the byte.

Error messages name the file, the check and how many statements failed. They never print a value, label or identifier from the data, because logs travel further than data should.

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
- Turtle, TriG, N-Triples and N-Quads are accepted. Formats that can fetch remote documents, such as JSON-LD, are not.
- A graph whose content changed must get a new `version`. A graph that did not change keeps its file, version and release time, so its readers see no trace of an update to some other graph.

## What a record graph may contain

| Statement | Becomes |
|---|---|
| `rdf:type` to a class in the ontology | The record's class, and a fact |
| `rdfs:label` or `skos:prefLabel` | Its label |
| `skos:notation` or `dcterms:identifier` | Its short code |
| `rdfs:comment`, `skos:definition` or `dcterms:description` | Its description |
| A relationship from the ontology, to another record | A link |
| A relationship from the ontology, to a literal | An attribute |
| `skos:exactMatch`, `skos:closeMatch` or `owl:sameAs` | A link. The two records are never merged |
| `procyon:uncertain` or `procyon:note` | A review note |

Anything else is refused. So is a blank node, and a link to a record that this same graph doesn't describe, because that would name something its readers may not know about.

An ontology graph may contain classes, relationships, labels, descriptions, `rdfs:subClassOf`, `rdfs:subPropertyOf`, `rdfs:domain`, `rdfs:range` and `procyon:chainOf`. Other OWL constructs are left out, and the summary says how many.

### Content that must never appear

The `policy` file lists predicate IRIs and text patterns that Procyon refuses to load. Release checks them against every statement, and Explorer checks them again before showing anything. Use the patterns for content that could hide inside a name, not only in a field of its own. This is a second line of defence. The publisher must remove such content before it reaches Procyon.

### Review notes

Notes give a reader context. They are never treated as errors, and a note only ever describes the one graph it belongs to.

- **Repeated**: the source stated the same thing more than once. It is counted once.
- **Missing**: a SHACL shape with `sh:severity sh:Warning` and `sh:minCount` was not met. The note is the shape's own `sh:message`.
- **Uncertain**: the publisher added `procyon:uncertain`. State no link for an uncertain match.
- **Limit**: a chain of links goes on beyond the longest one that is calculated.

## Reasoning

Each record graph is reasoned over alone, with its ontology. No conclusion ever combines two audiences, even for someone who may read both, so seeing a conclusion never says anything about data outside its own audience.

| Rule | Concludes | From |
|---|---|---|
| `rule_subproperty` | a broader link | a link, and one or more "kind of" steps between relationships (rdfs5, rdfs7) |
| `rule_subclass` | a broader class | a recorded class, and one or more "kind of" steps between classes (rdfs9, rdfs11) |
| `rule_domain` | the class of a link's start | a link and the relationship's domain, with any "kind of" steps (rdfs2) |
| `rule_range` | the class of a link's end | a link and the relationship's range, with any "kind of" steps (rdfs3) |
| `rule_chain` | one summary link | two to four recorded links in a row, and `procyon:chainOf` |

- A statement the source already makes is not concluded again.
- Every proof rests on original facts only: the recorded links in order, then the definitions in order. There are no conclusions built on hidden intermediate conclusions.
- One explanation is kept per conclusion: the first rule in the table that applies, then the fewest facts, then the first in identifier order. The same input always gives the same explanation.

### Why chains stop at four links

RDFS has no transitive relationships, so `procyon:chainOf` is Procyon's one addition. Without a limit, a chain of *n* links produces about *n*²/2 conclusions, and explanations too long to check by eye. Four links keep both small. When a chain goes on, a note says so. To connect two records without storing anything, use path search in Explorer, which looks up to four links away and reports an ordinary path, never a calculated fact.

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

## Identifiers

An IRI inside one of the configured `namespaces` becomes the namespace's prefix plus the rest of the IRI, if that gives 1 to 64 letters, digits, hyphens or underscores. Any other IRI becomes `x` and the first 22 characters of its SHA-256 in base64url. Two IRIs that would share an identifier stop the release. IRIs of records never reach Explorer, and must never contain restricted information.

## Released RDF

Each graph is also written as sorted N-Quads under a name of its own, `urn:procyon:graph:<id>:<version>` unless the configuration gives an `iri`. It holds every statement that Explorer can show, plus each generated note as a `procyon:Note`, so `verify` can rebuild the projection from the RDF alone. A graph of conclusions records each proof with [PROV-O](https://www.w3.org/TR/prov-o/): the statement `prov:wasGeneratedBy` an activity named by its fingerprint, which `prov:used` the premises in order and followed the rule as its plan.
