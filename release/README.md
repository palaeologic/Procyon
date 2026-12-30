# Offline publication

Run these commands from the repository root with the pinned Python environment active. Production credentials, real records and external endpoints are unnecessary.

```sh
python -m release --previous-demo
python -m release
python -m release --verify .local/releases/current.json --policy release/demo/verify.json
python -m unittest discover -s release
```

The first command is optional. It creates a prior release with one fewer original link and one fewer calculation. The second publishes the current example. Input files in [demo](demo/) are reviewed synthetic projections. Their SHA-256 digests in [policy.json](demo/policy.json) guard the exact bytes before parsing. A publisher must remove prohibited content and derived identifiers **upstream**. Keep host inputs and configuration outside this repository. Refuse unreviewed content. A predicate denylist alone cannot make arbitrary text safe.

## Activation and recovery

The POSIX publisher writes to a private staging directory, checks each pair, then atomically replaces the `.local/releases` symlink under an advisory lock. Never let the serving user write there. The pair names are `current.json` and `current.nq`, followed by `previous` and `older` when available. Resolve one generation per operation, verify pins and retry on a concurrent pointer change. The supported publisher uses a local filesystem with atomic renames. Database writes, remote filesystems, transactional crash recovery after power loss and Windows publication are outside this adapter.

- Run `python -m release --rollback` to restore the previous pair after rechecking it against the current approved demo. Revoke serving access independently of release rotation.
- A rejected build leaves the last validated version in place. In a release supervisor, call `python -m release --mark-failed b` after a failed or late job for graph `b`. This adds that graph and its dependents to `failed.json` without altering either version. Surface only failures in the reader’s own set. A successful activation clears markers. Per-graph `staleAt` also handles missed deadlines.
- Release dates are fixed synthetic UTC timestamps. The demo will eventually show a stale label. Clock time and build host have no bearing on the proof bytes.

## Host contract and admission

The supported host adapter verifies a paired named-graph RDF snapshot and catalog projection. Hosts with other RDF representations must first emit this v1 profile in their release pipeline. No live query, data import or origin credentials are involved.

1. Prepare an independently approved policy file matching the [example](demo/verify.json) and a sibling `shapes.ttl`. Keep both in a trusted, read-only location. Pin only the registered publisher and approved projection. Never derive trust from a file being checked.
2. Emit a snapshot that conforms to [snapshot.ts](../snapshot.ts) and the [shared types](../contract.ts). The JSON manifest carries graph metadata and the bounded field projection. The sibling `.nq` must match [the canonical export](rdf.py) byte for byte, including ordered proof premises. Only issued opaque identifiers, approved labels, declared types, approved literal fields and approved aliases are supported.
3. Run `python -m release --verify /path/to/manifest.json --policy /path/to/profile.json`. This recomputes statement IDs, dependencies, proofs and SHACL checks for each permitted graph closure in isolation, then reconstructs the RDF. It never feeds supplied N-Quads to a parser. A nonzero exit means no activation. On success, check the displayed SHA-256 pin against the authenticated host release manifest before configuring the read adapter. A checksum proves integrity relative to that pin. It cannot authenticate a publisher.
4. The serving layer must enforce the current grant and revocation policy independently on every request. Never expose the full N-Quads or manifest to a browser.

The profile requires numerically versioned software and ontology components, an operator-approved synthetic or host URN prefix, standard predicate aliases, a nonempty prohibited list, a shapes checksum and an approved profile digest for each graph. The digest covers catalog identity, audience, dependency declarations, all item metadata, literal assertions and all ontology statements. Changes to these need separate publisher review. The [profile_digest](verify.py) routine specifies the exact encoding. Only ordinary relation rows between already approved items can vary independently. Shapes support the small SHACL Core subset listed in [rdf.py](rdf.py). Remote contexts, imports and executable shapes are unsupported.

## Evidence model

Each graph has its own source, release time, deadline, version and content checksum. The top-level `release` identifies the publisher software version. A hidden-only data change never increments unrelated graph versions. All digests use SHA-256 over compact recursively key-sorted UTF-8 JSON with Unicode characters left intact. Sort item and fact arrays by ID. `count` counts assertions in the projection. Generated RDF type, label and provenance triples are extra.

Use [infer](reasoner.py) in a host pipeline with one record partition, its ontology, an empty matching Calculated partition and the version fields. It implements direct RDFS subproperty entailment and an explicit short-chain rule. The chain rule records the shortest indirect witness, choosing the lexically first match on ties. It excludes self, direct-only and repeated-node results, and stops after four edges. Even a reader allowed to see both record sets gets no cross-audience proof.

[RDF reification](https://www.w3.org/TR/rdf-schema/#ch_reificationvocab) identifies each assertion within its named graph. Every calculation records the activity, rule, versions and ordered original assertions including the ontology axiom using [PROV-O](https://www.w3.org/TR/prov-o/). One canonical explanation is stored per calculated assertion and graph. Additional proof alternatives, arbitrary OWL and general-purpose RDF canonicalization are outside this profile.

The verifier processes the snapshot in memory. Measure its limits on representative releases before deployment.
