# Performance

Measured on 30 December 2026 on a laptop with an Apple M1 Pro (8 cores, 32 GB), with macOS, Bun 1.5.0 and Chrome. The data is synthetic and twice the size that Procyon was planned for: 500,000 records and 2,287,707 facts, with some records that have about 5,000 neighbours. Run the commands to measure your own computer. [Databases](databases.md#how-long-an-answer-takes) has the same for live databases.

## Answers

Fifty people ask at the same time, without pauses. Half of them may see more than the others, so two separate indexes are at work. The times include HTTP, the session, both access checks and the worker.

| Request | Target, 95% | Half within | 95% within | 99% within |
|---|---|---|---|---|
| Follow a relationship, 500 neighbours | 2,000 ms | 6 ms | 23 ms | 39 ms |
| Ask a question with two conditions | 1,500 ms | 5 ms | 30 ms | 247 ms |
| Search while typing | | 5 ms | 31 ms | 84 ms |
| Open a record | | 4 ms | 22 ms | 39 ms |
| Count its links | | 4 ms | 21 ms | 37 ms |
| Find a path of up to 20 links | | 9 ms | 44 ms | 94 ms |
| Count by the class of linked records | | 8 ms | 56 ms | 377 ms |

None of the 16,000 requests failed. After the start, both indexes were ready in 2.2 seconds. Repeated runs differed by up to a third. We measured the last two rows later, while the computer also did other work. The other rows took up to twice as long then.

Procyon remembers an answer for a minute, so most of these questions had been asked before. Counting is the most work of all. When 50 people had 50 different sets of 125,000 records counted at the same moment, by the class of what they link to, half waited up to 1.4 seconds and the last one 2.7. An answer may take 3 seconds. After that, Procyon stops and says so.

```sh
bun bench/server.ts
bun bench/engine.ts
```

The first takes records, links, people and rounds as numbers. The second measures the engine alone, with the more unusual operations.

## Numbers, long paths and the map

The engine alone, without a server and without remembered answers. The records are the same 500,000, with a number and a date for each and a place for every fourth, which makes 3,537,707 facts. The computer also did other work.

| Request | Half within | 95% within |
|---|---|---|
| Count 125,000 records and average an attribute | 67 ms | 73 ms |
| The same for each of 120 months | 105 ms | 115 ms |
| The same by class of the linked records and year | 225 ms | 239 ms |
| The same for 85,928 linked records, sorted by average | 376 ms | 462 ms |
| List the records behind one month | 46 ms | 50 ms |
| Map 125,000 records, each with a place of its own | 48 ms | 69 ms |
| Map 125,000 records at the places they link to | 88 ms | 104 ms |
| Map the 500 records on a graph | 0.8 ms | 1 ms |
| Find a path of up to 20 links | 1.3 ms | 1.5 ms |

The search for a path starts from both ends, and stops after going along ten million links. These are the hardest cases we thought of. The second one takes six million:

| Path of up to 20 links | Half within | 95% within |
|---|---|---|
| None, between two unconnected halves of 250,000 records and 500,000 links each | 87 ms | 102 ms |
| Five of 300<sup>19</sup> equally short ones, through 19 layers of 300 records that are all joined | 98 ms | 106 ms |
| One of 11 links, along ten records with 50,000 neighbours each | 33 ms | 36 ms |

```sh
bun bench/engine.ts
bun bench/paths.ts
```

## Memory

| Facts in one index | While it loads | Afterwards |
|---|---|---|
| 2,287,707 | 1,070 MB | 230 MB |
| 1,160,911 | 580 MB | 120 MB |

There is one index for each exact set of graphs that people use, and a second one for a moment when a new version loads. Give the server room for the peaks: a first guess is 500 MB, plus 100 MB for each index and million facts, plus 500 MB for each million facts in the largest one. "What changed" loads earlier versions as well and drops them two minutes after the last use.

```sh
bun bench/memory.ts
```

It takes records and links as numbers.

## SPARQL and GraphQL

One person asks one question after another, over HTTP. The larger release holds 100,000 records and 200,000 links with their proofs, which makes 3.1 million statements. Other work was going on at the same time.

| | Demo | 100,000 records |
|---|---|---|
| SPARQL, first answer, which loads the data | 0.1 s | 11 s |
| Memory of its process | 57 MB | 1,050 MB |
| Everything about one record | 0.6 ms | 0.6 ms |
| The 20 targets with the most receptors | 0.8 ms | 38 ms |
| Count all statements | 1.8 ms | 570 ms |
| A query that would never end | stopped after 10 s | stopped after 1 s, for its memory |
| The next answer after that | 0.1 s | 11 s |
| GraphQL, one record with its links | 0.8 ms | 0.8 ms |
| GraphQL, 20 targets with at least 10 receptors | 0.9 ms | 5.5 ms |
| GraphQL, a search | 0.5 ms | 5.2 ms |

A stopped query holds up only SPARQL, and only for people with exactly the same access. GraphQL uses the index that the app uses.

Without an address, `bench/query.ts` measures the demo:

```sh
bun bench/query.ts
python bench/release.py --records 100000 --links 200000 --keep DIR && bun bench/query.ts DIR/releases
```

## The graph

The budget, for 2,000 records on one graph: at least 30 frames a second while moving and zooming, and at most 100 ms from a key press or click to the screen in 95% of cases. Measured at 1440 by 900 on a screen with double resolution:

| | 26 records | 501 records | 2,000 records |
|---|---|---|---|
| Open a saved view | 0.1 s | 0.3 s | 0.8 s |
| Move the view | 60 frames/s | 60 frames/s | 60 frames/s |
| Zoom | 60 frames/s | 60 frames/s | 59 frames/s |
| Drag the record that all links start from | 60 frames/s | 57 frames/s | 60 frames/s |
| Key press to screen, 95% | 24 ms | 24 ms | 56 ms |
| Click to screen, 95% | 24 ms | 40 ms | 80 ms |

The map with 2,000 places opens in 0.6 seconds. It moves and zooms with 60 frames a second, and a key press shows within 32 ms in 95% of cases. The outline of the world is one file of 240 kB, or 97 kB compressed, that the browser loads when someone opens the first map.

```sh
bun run build && bun bench/canvas.ts
```

This needs Google Chrome.

## Hidden or invented

Could someone tell from the time an answer takes whether a hidden record exists? Someone who may see neither asked about hidden and invented records in random order, 6,000 times each for seven kinds of question: open a record, count its links, follow a link, search, find a path, ask for a reason, open a shared view.

**We found no difference.** The median times were equal to within 1 microsecond. A rank-sum test gave values between -2.0 and 1.0 for six of the questions, where values beyond 3 are unlikely to be chance. Finding a path gave 3.5. We repeated that one three times with 30,000 answers for each side and got -0.4, -1.1 and -0.2, so it was chance. As a control we compared a *visible* record with an invented one: 10 microseconds and a value of 17, so the method does notice small differences.

SPARQL, GraphQL and opening an address from an answer gave no difference either. Seven kinds of question, with 4,000 answers for each side, gave values between -0.9 and 1.7. The control gave 14.5.

This says nothing about readers of *different* sets of graphs who share a computer. They can notice that it is busy. [SECURITY.md](../SECURITY.md#what-it-cannot-protect-against) says what to do if that matters.

```sh
bun bench/timing.ts
bun bench/query.ts
```

## Releases

Publishing 500,000 records and 1,000,000 links takes 214 seconds and 3.1 GB of memory. [docs/release.md](release.md#size-and-time) has the steps, and `python bench/release.py` repeats it.

## Not measured

- Other computers. Expect a small server to be two or three times slower, which still leaves room.
- The time over a real network, which adds to every number above.
- Linux. The tests run there, but these measurements don't.
