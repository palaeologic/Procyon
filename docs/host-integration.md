# Use Procyon inside another platform

This page is for a platform that already has its own data releases, sign-in and permissions, and wants Procyon to show and explain its graphs. Everything here is configuration or a small adapter. Nothing needs a fork.

| Your platform has | Give Procyon | How |
|---|---|---|
| Released, validated named graphs | The same graphs, through the release step | [Graphs](#graphs) |
| Rules about who may read what | The exact graph ids for one person, when it asks | [Permissions](#permissions) |
| OpenID Connect sign-in | An application registration | [Sign-in](#sign-in) |
| Its own name and warnings | A title and a notice | [Names](#names) |

## Graphs

Run Procyon's release step at the end of your own pipeline, on the files you have just released. It doesn't replace your process. It turns your RDF into the form that Explorer reads, and checks it once more on the way.

One dataset with many named graphs is enough. Name the graph to read, and the digest of your file:

```json
{
  "id": "set-a", "role": "records", "origin": "Record set A", "audience": "standard",
  "version": "2", "sourceAt": "2026-12-29T09:00:00Z", "ontology": "definitions",
  "files": [{
    "path": "released.nq",
    "graph": "https://host.example.org/graphs/set-a/7",
    "sha256": "<SHA-256 of released.nq>"
  }],
  "conclusions": { "id": "set-a-calculated", "origin": "Calculated from Record set A" }
}
```

```sh
python -m release publish release.json --to /srv/procyon/releases --at 2026-12-30T09:00:00Z
```

- **Your versions and times stay yours.** Readers see the `origin`, `version` and `sourceAt` you give. `--at` sets the release time, so the same input always gives the same files.
- **Split graphs by who may read them.** One record graph is one unit of access. Put data for different audiences in different graphs, however your platform stores it.
- **Every calculated fact needs a proof**, so Procyon calculates conclusions itself, from your original facts and ontology. Don't pass on conclusions that your platform has drawn: Explorer would show them as original.
- **Mark trouble.** When one of your releases is late or withdrawn, run `python -m release late GRAPH` or `python -m release quarantine GRAPH`. Both work without a new release.
- **Approve what goes live.** If your platform signs off releases, let it write the digest that `check` prints into the file of [approved releases](deploy.md#approve-releases).

[docs/release.md](release.md) has every setting, and says which statements a graph may contain.

### Only the reasoner

`release/reasoner.py` works on plain facts, without files. Call it from Python if you want to store conclusions and proofs yourself:

```python
from release.reasoner import infer

records = [("target014", "recordedReceptor", "receptor001")]
ontology = [("recordedReceptor", "rdfs_subPropertyOf", "recordedAssociation")]
found = infer(records, ontology, {"rule_subproperty"})
# {("target014", "recordedAssociation", "receptor001"): Proof(rule="rule_subproperty", records=(0,), ontology=(0,), steps=1)}
```

The numbers in a proof are positions in the two lists. With [other rules](reasoning.md) than the five that need only RDFS and `procyon:chainOf`, pass attributes as `values` too. The numbers then go on after the records: first the values, then the conclusions in the order in which you get them. Pass only what the same people may read, because a proof can only be shown to those who may see everything in it.

### Your own store

The server asks for released files through `ReleaseSource` in [server/releases.ts](../server/releases.ts), which has three methods: what is live now, and where the projection and the RDF with a given digest are. The built-in one follows a directory. If your platform keeps files elsewhere, copying them into a directory is usually simpler than another implementation.

You can also write the files without our release step. [contract/release.ts](../contract/release.ts) describes them, and the server refuses a file that breaks a rule. You would have to do the checks and calculate the proofs yourself, so we don't recommend it.

## Permissions

Your platform stays the only place that decides. Before every answer Procyon asks your service about one person, by issuer and subject, and gets back exact graph ids and capabilities. [docs/deploy.md](deploy.md#permission-service) shows the request and the reply.

- **Procyon never adds to an answer.** A graph that isn't in the current release, or that rests on one missing from the list, is left out.
- **No reply means no data.** So does a late, malformed or expired reply.
- **Removed access works within 5 seconds**, also for saved views and for searches that were answered before.
- Prefer groups? Resolve them in your service. Procyon knows graphs and people only.

## Sign-in

Register Procyon as a web application at your OpenID Connect provider ([settings](deploy.md#sign-in)). The issuer and subject it gives must be the same ones that your permission service knows. Procyon never uses an email address to recognise someone.

Someone who is already signed in at your provider only has to click once. Procyon can't be shown inside a frame of another site, so open it in a tab of its own.

## Names

- `PROCYON_TITLE` is the name at the top of every page.
- `PROCYON_NOTICE` is a sentence that is always in sight, for example how a recorded link should not be read. It is also part of every export.
- `namespaces` in the release configuration turns your IRIs into short identifiers.

A logo and colours of your own aren't possible yet.

## What your reviewers will ask for

| Question | Answer |
|---|---|
| Which licences does it bring? | [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) and the [policy](licences.md) |
| How is one reader's data kept from another? | [SECURITY.md](../SECURITY.md), with the test behind each promise |
| Is it accessible? | [Accessibility](accessibility.md) |
| Will it cope with our data? | [Performance](performance.md) |
| What does it store? | [What is kept, and for how long](architecture.md#what-is-kept-and-for-how-long) |
| How does it run? | [Deploy](deploy.md) and the [container recipe](../packaging/README.md), which nobody has built or run yet |
