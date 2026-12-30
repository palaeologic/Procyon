# Roadmap

What works today, what may come next, and what needs a decision first. Nothing here is a promise.

## Works today

- Search, explore, table, paths between two records, questions from menus or in plain words
- "Why?" for every calculated fact, definitions, and what changed since the version before
- Saved and shared views, export, change proposals as files
- Release from RDF with SHACL, five rules, proofs, rollback and quarantine
- Sign-in with OpenID Connect, an access file or your own permission service

Plain-language questions are understood by a small set of rules in the browser, not by a language model. They cover links, counts and attributes. Whatever Procyon doesn't understand, it says, and the menus take over.

## Before anyone relies on it

1. **Build and run the container.** The recipe is checked, but no image has been built yet.
2. **Watch people use it.** Tests show that explaining a calculated link and finding a definition take at most 8 steps, and answering a question at most 12. How long people need, whether they get it right and how clear they find it can only be measured with people, and compared with the tools they use now.
3. **Try it with assistive technology.** See [Accessibility](accessibility.md#known-gaps).
4. **Register the vocabulary's namespace** at [w3id.org](https://w3id.org/). Until then its addresses lead nowhere.
5. **Ask someone outside the project** to look for ways around the separation of readers.

## Candidates

- **A client library and tools for other programs.** The exploration contract is typed and versioned, so a small library would do. Programs would need sign-in of their own, with the same access checks.
- **A workbench for experts.** Longer questions, several steps, results as a table. It would extend the typed questions. SPARQL would have to be parsed, limited to reading, and run on the reader's own graphs only.
- **An editor for mappings.** Today a steward's proposal is a file that someone reviews. An editor could show the effect of a change before it is proposed. Procyon would still not change data.
- **More rules**, if someone needs them. Each one needs an explanation that a reader can follow.
- **Logo and colours** of your own, and other languages.

## Needs a decision: live sources

A "virtual graph" answers from a live database instead of a released file, for example with [Ontop](https://ontop-vkg.org/). It is the most asked-for feature of large graph products, and it breaks the promises that Procyon is built on:

| Promise | With released files | With a live source |
|---|---|---|
| Checked before anyone sees it | Yes | No, only the mapping is |
| Rollback | Yes | No |
| The same explanation tomorrow | Yes | No, the data may have changed |
| Access per graph | By loading only those graphs | By trusting the source's own rules, or filtering |
| Hidden data leaves no trace | Not in memory | Counts and times come from a shared database |
| No credentials to a source | Yes | No, the server needs one |

If it is needed, we suggest these limits:

1. A separate adapter behind the same exploration contract, off by default, in its own process.
2. Only for sources where a whole graph has one audience.
3. A label on every fact, "Live, not released", and neither conclusions nor "Why?".
4. A read-only account, fixed queries, and a time limit.
5. No joining with released graphs in the first version.

Often a more frequent release does the job. One of 500,000 records takes under four minutes.
