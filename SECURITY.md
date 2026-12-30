# Security

## Report a vulnerability

Report it privately. On the repository's GitHub page, open **Security and quality**, choose **Report a vulnerability**, and fill in the form. Only the maintainers see the report. Please don't open a public issue or pull request for it.

Say which version or commit you used, what you did, what you saw, and what an attacker gains. Use the synthetic demo data to show the problem. **Never send real data, and never include an amino-acid or nucleotide sequence**, also not in a screenshot or a log.

You will get an answer in the report itself. There is no fixed response time and no reward. If you would like to be named when the fix is published, say so.

## What is supported

Procyon has no numbered releases with long-term support. Fixes go to the `main` branch. Before you report something, check that it still happens there.

These count as vulnerabilities:

- A reader learns something about a graph they may not read: its content, its size, its name, or that it exists or was updated.
- Someone signs in as another person, keeps access after it was removed, or opens a saved view and sees more than their own access allows.
- Text from the data runs as code or changes the page.
- Procyon shows content that the policy file prohibits.
- Someone without an account can stop the service with little effort.

A deployment that ignores [docs/deploy.md](docs/deploy.md), such as a server reachable without HTTPS, is not a vulnerability in Procyon. If the document is unclear, a normal issue is welcome.

## What Procyon protects

An organisation publishes several graphs. Each reader may see some of them. The main promise is that **a reader learns nothing about the others**, not even that they exist.

This promise needs [access rules](docs/deploy.md#access). Without them everyone who can sign in sees every graph, and the server says so in its log when it starts.

| Measure | How it works |
|---|---|
| One index per exact set of graphs | A separate worker answers for each set. It opens only the files of those graphs, so data hidden from its readers is not in its memory. Counts, search results, paths and suggestions come from that index alone. |
| Access checked before every answer | The server asks the access catalog or the permission service each time, and again before it sends the answer. If it gets no usable reply, the reader gets no data. The answer of a permission service is kept for at most 5 seconds. |
| The same answer for hidden and missing | An identifier grants nothing. A hidden item and an invented one give the same answer. |
| Conclusions stay within one audience | Every calculated fact rests on record graphs of one audience and their ontology. Only someone who may read all of them sees it. |
| Query languages only where allowed | The app asks with a short list of typed operations. SPARQL and GraphQL need the capability `query`. They run on the reader's own graphs and only read. Updates, `SERVICE` and `LOAD` are refused. Time, memory and size are limited. No text from a reader ever becomes SQL. |
| Tokens for programs | A token works for the two query addresses only, for 8 hours. It ends when its owner signs out or the server restarts. Access is looked up for its owner each time. |
| Sources are only read | The Django export and database connections use read-only transactions or sessions, which PostgreSQL, MySQL and SQLite enforce themselves. The import from a GraphQL API sends queries only, follows no redirect, needs HTTPS for other computers, and never prints a header. Fields with [private names](docs/private-fields.md) stay out until someone asks for them. |
| Your own files stay on your computer | `bun run open` listens on the loopback address only, needs a link that works once, and deletes its copy when it ends. It refuses to start beside settings for a deployment. |
| Data is untrusted text | Labels, descriptions and values are shown as text, never as HTML, a script or a link to follow. |
| Two checks for prohibited content | The release step refuses statements that match the policy file. The server checks again when it loads a release. |
| Only intact, approved releases | Every file is named by its SHA-256 and checked against it. With a file of approved releases, the server refuses any other release and keeps the last good one. |
| Sign-in through your own provider | Procyon uses OpenID Connect and stores no passwords. People are matched by issuer and subject, never by email address. |
| Saved views hold steps, not results | Opening one repeats its steps with the access of whoever opens it. |
| Logs without data | Messages for the operator hold no search, label, identifier or person. |

## What it cannot protect against

- **Timing on shared hardware.** Readers of different sets share processors, memory and disks when one computer serves them. A busy neighbour can make an answer slower, and nobody can prove that such a difference never reveals anything. If that matters, run one instance per set of graphs, on separate computers. [docs/deploy.md](docs/deploy.md#isolation) explains the choice.
- **What readers already have.** Removing access stops new answers. It can't take back what someone saw, exported, copied or photographed.
- **A dishonest publisher.** Whoever publishes decides what is in a graph and who belongs to its audience. Someone who can write to the release directory and to the file of approved releases controls what readers see. A digest proves that a file didn't change, not that it is true.
- **Content the policy doesn't describe.** The policy finds the predicates and patterns it lists. It is a second line of defence. The publisher has to remove restricted content first.
- **A compromised host.** An administrator of the server, the identity provider, the permission service or the database can get around Procyon.
- **A compromised browser.** Extensions and malware on a reader's computer see what the reader sees.
- **Large attacks on the network.** Limits inside Procyon keep one reader from using everything. They don't replace a proxy or firewall in front of it.
- **Later flaws in dependencies.** Versions are pinned, so a flaw stays until someone updates. Nothing updates itself.

- **A stolen token.** Whoever has it can ask as its owner until it ends. It can't change anything, sign in, open saved views or make another token. Removing the owner's access stops it with the next question. Someone who gets into an open session can make a token that outlives it, until the owner signs out or 8 hours have passed.
- **Addresses of records.** Readers with `query` see the IRIs of the records and graphs they may read. Don't put anything secret into an IRI.
- **What a live database gives away by itself.** Other people's work can make it slower, and its own administrators see every question that Procyon asks it.

## How each point is tested

Every change runs these tests on GitHub. [CONTRIBUTING.md](CONTRIBUTING.md#commands) says how to run them yourself.

| Point | Test |
|---|---|
| Hidden data leaves no trace, separate indexes, same answer for hidden and missing | `engine/isolation.test.ts` and `engine/engine.test.ts`, run by `bun run test` |
| Access before every answer, sign-in, sessions, permission service | `tests/app.test.ts`, `tests/access.test.ts` and `tests/signin.test.ts`, run by `bun run test` |
| SPARQL, GraphQL and tokens | `engine/sparql.test.ts`, `engine/graphql.test.ts`, `tests/sparql.test.ts` and `tests/query.test.ts`, run by `bun run test` |
| Sources can't be written to, live databases follow access rules | `sources/sql/` and `tests/live.test.ts`, run by `bun run test`, and `examples/django-lab/test.sh` |
| Text stays text, and what a reader really sees | `bun run test:e2e`, in Chrome |
| Release checks, prohibited content, separate audiences, rollback and quarantine | `python -m unittest discover -s release/tests -t .` |
| Released RDF gives exactly the files that Procyon reads | `python -m release verify` |
| Saved views with the smallest database rights, over TLS | `tests/views.test.ts` |
| No secret in any commit | `sh scripts/secrets.sh` |
| Pinned dependencies with known licences | `bun run notices --check` |
| Container files match their digests | `python packaging/test_prepare.py` and `prepare.py --check` |

Measured but not part of every run: whether a hidden record takes the same time as one that doesn't exist ([Performance](docs/performance.md#hidden-or-invented)). Not tested: timing differences between sets of graphs on shared hardware, and the container while it runs. Nobody outside the project has audited the code.
