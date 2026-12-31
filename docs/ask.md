# Explore and ask

How to look around in your data, ask it something without a query language, and read the answers. Every answer covers exactly the data you can see. If something was left out or stopped, the answer says so.

To try it, start the app on a small invented survey. It has samples from real cities, with numbers, dates and places.

```sh
bun run build && bun tests/survey/start.ts
```

## Explore

Search for a record by its name or code, or open one of the classes below the search. The menus in the search field narrow it down to a class or a source, and you always see which ones are on.

A record starts a graph. The dashed boxes around it say which links it has, and how many. Choose one to add what is behind it, up to 25 records at a time.

| Where | What you find there |
|---|---|
| Left | The search. When it is empty, everything on the graph, by class. The eye beside a class or a link hides it on the graph |
| Middle | The graph. Drag it to move it, and turn the wheel to zoom. **Table** and **Map** show the same records in another way |
| Right | What you selected: its links, its attributes, and where each of them comes from |

Both sides can be closed when you want the whole page for the graph. **Undo** takes back every step. **Start over** leads to the first page, and from there you can go back to your graph.

**Definitions** is laid out the same way. It shows the classes and how they are linked, with a list of all of them beside it.

## Ask a question

Open **Ask** and write the question in your own words, or put it together from the menus below. Once there is an answer, it takes the room of the page. Your words stay in the field above it, so you can change them or write the next question. The sentence beside them always says what was really asked, and **Edit** opens the menus with it.

| In your own words | What it does |
|---|---|
| Which samples have no staining? | Finds records by their links |
| Which stainings have a dilution from 200? | Finds records by an attribute |
| How many samples per site and month? | Counts them in groups |
| Average dilution per isotype | Compares an attribute |
| Where are the samples? | Shows them on the map |

Procyon understands the names in **Definitions**, also in the plural, and a small set of phrases. It does so in your browser and without a language model. It never guesses:

- **If a word isn't a name here**, it says which one, and offers the names that it could be a part of. "Average concentration per isotype" leads to "Concentration in mg/ml".
- **If your words fit several things**, it asks which one you mean.
- **If two sources have a class of the same name**, what you ask for often leaves only one of them. Otherwise it asks. The sentence and the menus say which source a class is from.

## Count and compare

Choose **Count and compare** above an answer. You can count the records, or take the sum, average, smallest or largest value of an attribute. Group by up to two things: the class, an attribute, a linked record, or an attribute of a record up to three links away. Dates can be grouped by year, month or day.

**Select a number to see the records behind it**, with what each of them states. So you can check every number.

How the numbers are made:

- **A record can belong to several groups.** A sample taken at two sites counts at both, and a record with two classes counts in both. Then the groups add up to more than the whole, and the page says how many records that concerns.
- **No value is not zero.** Records without a value are counted in a column of their own.
- **Words among numbers** are left out of sums and averages, and counted. A dilution of "neat" is one.
- **Decimal numbers are added exactly**, so 0.1 and 0.2 make 0.3. An average is rounded to 12 digits.
- **Dates** have an earliest and a latest value, and no sum. They are grouped as they were written, without converting time zones.
- **If two sources state the same value** for one record, it counts once.
- **"None recorded"** holds the records that belong to no other group. It has a number but no bar.

**Leave out some groups** keeps only groups with at least or at most a number that you give. The page says how many were left out. **Export as CSV** writes every group, also those that aren't on screen yet, with all digits.

## Find a path

**Find a path**, above the graph, looks for the shortest chain of links between two records. It follows links in both directions. A shared class doesn't count as a connection.

It looks up to 6 links away first. If there is nothing, you can look further, up to 20 links. A path tells you how records are linked. It is not a new fact.

When several paths are equally short, **Details** shows up to five of them one by one, in the order of the names on them, and says when there are more. A saved view opens with the first.

A long path is drawn in rows. **Details** and **Table** tell it record by record. An arrow up marks a link that was recorded the other way round.

## The map

**Map** appears beside **Graph** and **Table**, and above an answer, when there is something to show.

| Procyon finds a place in | Example |
|---|---|
| Attributes called latitude and longitude, lat and long, lat and lon, or lat and lng | From a database |
| `geo:lat` and `geo:long`, WGS 84 | `47.5596` and `7.5886` |
| `schema:latitude` and `schema:longitude` | The same |
| `geo:asWKT`, GeoSPARQL | `POINT(7.5886 47.5596)`, longitude first |
| A record behind `geo:hasGeometry`, `geo:location` or `schema:geo` | One of the above |

- **A record without coordinates stands at the place of a record it links to**, such as a sample at its site. The map and the table say whose place it is and by which link.
- **Not on the map, but counted:** records whose coordinates are out of range, half missing or contradict each other, and records without any.
- Coordinates are degrees in WGS 84. Only points are shown, not areas or routes.

A mark with a number stands for several records. Select it to list them. A mark with a second ring stands for several places, and selecting it comes closer. The table beside the map holds the same records.

**The map is for orientation.** One pixel is never less than about a kilometre at the equator, so it can't show a street. The outline comes from [Natural Earth](https://www.naturalearthdata.com/), which is in the public domain. The lines between countries are thin and have no names. They take no position on who owns what.

**Nothing leaves your server.** There are no map tiles. The outline is one file of Procyon's own ([how it is made](../scripts/world.ts)).

## Limits

| | At most |
|---|---|
| Conditions in a question | 8, up to 3 inside each other |
| Things to group by | 2, each up to 3 links away |
| Groups | 100,000 |
| Links in a path | 20 |
| Paths of the same length | 5 |
| Places on one map | 2,000, those with the most records |

When an answer would take too long or grow too large, Procyon stops and says so. It never shows a part as if it were the whole. [Performance](performance.md) has the times we measured.

**Live databases** can do all of this too. With very many records, some answers take too long and are stopped. [Databases](databases.md#how-long-an-answer-takes) has measurements and says which indexes help.

## For programs

**Show the request** gives the exact request behind a question. [contract/explorer.ts](../contract/explorer.ts) describes all of them: `pattern` for questions, `totals`, `path` and `places`. If you know SPARQL or GraphQL, you can [ask in those](query.md) too.
