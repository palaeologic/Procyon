# Databases

Procyon can show the tables of a SQL database as a graph. A row becomes a record, a column becomes an attribute, and a foreign key becomes a link. It reads PostgreSQL (13 or newer), MySQL (8 or newer) and SQLite. MariaDB should work like MySQL, but **we haven't tried it**.

There are two ways:

| | Snapshot | Live |
|---|---|---|
| What happens | The data is copied into a release | The database is asked for every answer |
| Someone changes a row | You see it after the next import | You see it with the next question |
| Checked before anyone sees it | Yes | No |
| "What changed", and going back to an earlier version | Yes | No |
| Conclusions, and "Why?" | Yes | No |
| [SPARQL and GraphQL](query.md) | Yes | No |
| Questions, numbers, paths and the map | Yes | Yes |
| The database has to run | While it is read | All the time |

Use a snapshot for data that people rely on. Use a live view to look at what is there right now.

**There is a way in between:** a snapshot that renews itself. With `--every 5m`, Procyon reads the database again every five minutes, and the page says when there is something new. Conclusions, SPARQL and GraphQL work as in any snapshot, and "What changed" shows the difference.

## Look at your own database

A snapshot, one that renews itself, a live view, and a live view of two databases as one graph:

```sh
bun run open postgres://reader@localhost/lab
bun run open postgres://reader@localhost/lab --every 5m
bun run open --live postgres://reader@localhost/lab
bun run open --live postgres://reader@localhost/lab sqlite:genes.db
```

Only you can open the page, and only on this computer. If you name several databases, every fact says which one it comes from.

## Addresses and passwords

| Address | Database |
|---|---|
| `postgres://USER@HOST:PORT/NAME` | PostgreSQL |
| `mysql://USER@HOST:PORT/NAME`, `mariadb://…` | MySQL, MariaDB |
| `sqlite:FILE` | A file |

Procyon calls a database what it is called there. To choose another name, put it in front: `lab=postgres://reader@localhost/main`. The mapping, access rules and messages use this name.

**Don't type a password into an address.** Other people who use the computer can read it there. Put it into the variable `PGPASSWORD` or `MYSQL_PWD`, or into a file that only you can read, and name that file in the address:

```sh
bun run open --live 'postgres://reader@db.example.org/lab?password_file=/home/me/.lab-password'
```

An address can end with these options:

| Option | Meaning |
|---|---|
| `password_file` | File with the password |
| `password_env` | Environment variable with the password, if several databases need different ones |
| `sslmode` | How the connection is protected: `verify-full`, `require`, `prefer` or `disable` |
| `sslrootcert` | Certificate of a private authority that signed the certificate of the server |
| `host`, `user` | For a socket, such as `host=/var/run/postgresql` |

**The connection to another computer is encrypted**, and the server has to prove who it is with a valid certificate (`verify-full`). If the address asks for less, the terminal says what that means. On your own computer, Procyon uses encryption if the server offers it.

Messages name a database, a table or a check. They never repeat an address, a password or data.

## Procyon only reads

The database itself makes sure of it. PostgreSQL gets a read-only session, MySQL read-only transactions, and an SQLite file is opened for reading. A statement ends by itself after ten seconds in a live view and after two minutes in an import. Procyon uses at most eight connections to a server, or four processes for a file.

Still, give Procyon an account of its own that may only read. It can't show what this account can't read:

```sql
CREATE ROLE reader LOGIN PASSWORD '<long random password>';
GRANT USAGE ON SCHEMA public TO reader;
GRANT SELECT ON lab_antibody, lab_marker TO reader;
```

If an SQLite database is in WAL mode, SQLite itself puts two small files next to it. Procyon then has to be allowed to write to that folder.

## How tables become a graph

A **mapping** says which table is which class. Without one, Procyon makes a guess from names, keys and comments:

- A table that does nothing but join two others becomes one link between them.
- A table whose key points at another table, as Django does it for inheritance, becomes a narrower class. Its rows are records of both classes.
- `lab_celltype` with a column `added_on` becomes "Cell type" with "Added on". Comments become descriptions.
- A record gets its name from a column such as `name`, `title`, `label` or `symbol`. Without one, it is called "Antibody 42".

The terminal says what the guess leaves out, and how often:

- tables that a framework keeps for itself, such as `django_*`, `auth_*`, sessions and migrations
- tables and views without a key, because nothing can point at one of their rows
- columns with files, images or other content that isn't text
- columns whose names [sound private](private-fields.md), such as a password, a token or an e-mail address

**Read the mapping before you show the data to others.** Names don't say everything. A column called `notes` can hold anything.

### Change the mapping

Write the guess to a file, change it, and use it for a snapshot or live:

```sh
bun run import postgres://reader@localhost/lab --write-mapping mapping.json
bun run open --live postgres://reader@localhost/lab --mapping mapping.json
```

Procyon never writes the mapping over a file that is already there, so your changes are safe. To see what they do while you make them, open a snapshot that renews itself. Save the file, and the page soon offers the new version:

```sh
bun run open postgres://reader@localhost/lab --mapping mapping.json --every 10s
```

This is what such a file looks like:

```json
{
  "v": 1, "title": "Example lab", "base": "https://example.org/lab/",
  "classes": [
    { "id": "Antibody", "label": "Antibody", "source": "lab", "table": "lab_antibody", "key": ["id"], "name": "name", "code": "catalogue_number",
      "attributes": [{ "id": "Antibody_clone", "column": "clone", "label": "Clone", "datatype": "string" }] },
    { "id": "Marker", "label": "Marker", "source": "lab", "table": "lab_marker", "key": ["id"], "name": "name", "attributes": [] },
    { "id": "CellType", "label": "Cell type", "source": "lab", "table": "lab_celltype", "key": ["id"], "name": "name", "attributes": [] }
  ],
  "links": [
    { "id": "Antibody_target", "label": "Target", "from": "Antibody", "to": "Marker", "columns": ["target_id"] },
    { "id": "CellType_markers", "label": "Markers", "from": "CellType", "to": "Marker",
      "through": { "table": "lab_celltype_markers", "from": ["celltype_id"], "to": ["marker_id"] } }
  ]
}
```

| Field | Meaning |
|---|---|
| `title`, `base` | Name of the data as a whole, and the start of every address in a snapshot |
| `source`, `schema`, `table` | Where the rows are. `source` is the name of the database. `schema` is only there for tables outside the usual one |
| `key` | Columns that together are different in every row. Name some for a view, which has no key of its own |
| `broader` | A broader class whose table has a row with the same key for the same record |
| `name`, `code`, `about` | Columns with the name of a record, a short code that people know it by, and a text about it |
| `attributes` | Other columns to show. `datatype` is `string`, `integer`, `decimal`, `double`, `boolean`, `date`, `dateTime` or `time` |
| `columns`, `toColumns` | Columns of the first table that hold what the second has in its key, or in `toColumns` |
| `through` | A table that joins the two |
| `description` | What readers see as the meaning. Allowed for classes, attributes and links |

The id of an attribute or a link starts with the id of its class and an underscore. Procyon refuses a field that it doesn't know, and says where it is.

### Link two databases

The guess never links one database to another. You can add such a link if a column on each side holds the same values. This one leads from a marker to its gene in a second database called `genes`:

```json
{ "id": "Marker_gene", "label": "Gene", "from": "Marker", "to": "Gene", "columns": ["gene_symbol"] }
```

The two values have to be the same letter for letter. If the column is an attribute already, take it out of `attributes` first, or give the link another id.

### Names of records

A record keeps one identifier in a snapshot and live, such as `Antibody-42`, or `Reading-P1-A1` for a key of two columns. It has at most 64 characters. A key with spaces or special characters is written in base64url. A key that is too long becomes a digest, which stays the same as long as the key does.

## Take a snapshot

```sh
bun run import postgres://reader@localhost/lab --to lab.nt [--mapping mapping.json]
```

The file holds the classes, attributes, links and records as RDF. [Release](release.md#start-from-any-rdf-file) says how a file becomes a checked version for others, also every night by itself. Everything from one database is from one moment, whatever is written meanwhile. Several databases are read at the same time, and each has a moment of its own.

If you name several databases, end the name after `--to` with a slash. Each one then gets a file of its own in a new folder, and stays [a source of its own](release.md#conclusions-from-several-record-graphs) in a release:

```sh
bun run import postgres://reader@localhost/lab sqlite:genes.db --mapping mapping.json --to night-0231/
python -m release draft night-0231/*.nt --into draft-0231 --to releases
```

## Go live for an organisation

`PROCYON_LIVE` names a file with the databases and takes the place of `PROCYON_RELEASES`. One server shows live databases or releases, never both. Every other setting stays as [Deploy](deploy.md#settings) describes it.

```json
{
  "v": 1,
  "mapping": "mapping.json",
  "databases": [
    { "id": "lab", "origin": "Laboratory", "address": "postgres://reader@db.example.org/lab?password_file=/run/secrets/lab" },
    { "id": "genes", "origin": "Gene list", "address": "sqlite:/srv/genes.db" }
  ]
}
```

Readers see `origin` as the source. `mapping` is a path from this file, and the `source` of each class in it is one of these ids. Restart the server when you change this file, the mapping or a table that it names.

**Access.** Each database is one graph. Give its id in your [access rules](deploy.md#access) like that of a released graph. Someone without access to a database gets no trace of it: no record, no count and no link into it.

**The policy file** applies as well. The server never sends a text that it prohibits, and nobody can find a record by it. A record whose name is prohibited is called "Antibody 42", and its details say how many texts are held back. The database has to understand the patterns too, so use letters, `[classes]`, groups, `|` and `{counts}` up to 255. The server doesn't start with anything else.

**When a database is away**, the others go on. Readers see which one is missing, and no total that leaves it out. The server tries again every few seconds. Its log says `database-failed` with the reason, and later `database-back`. A database whose tables aren't what the mapping says is treated the same way. `/ready` says nothing about the databases.

## What a live view can't do

- **Nothing in it was checked.** It can hold mistakes that a release would have refused, and two answers can differ because someone changed a row in between.
- **There are no conclusions**, so there is no "Why?", no "What changed", and no rules.
- **Some answers take too long.** Procyon then stops and says so. It never shows a part as if it were the whole.
- **Totals can be missing.** A number is exact or not there. Procyon gives up counting a list after 1.5 seconds. The numbers in the overview can be a minute old.
- **Long lists are in the order of the database.** With more than 5,000 records, "Sample 10" comes before "Sample 9".
- **Links between databases have limits.** A question follows up to 10,000 different values. Counting in groups of another database, and the places of records in another one, work for up to 5,000 records. A search for a path gives up when one step has more than 20,000 links.
- **Time can give something away.** Answers hold no trace of hidden data. But the databases are shared, so how long an answer takes can depend on what others do.

## How long an answer takes

An answer that isn't there after three seconds is given up, in the database too. Measured on 30 December 2026 on a laptop with an Apple M1 Pro, one question at a time, on a table with a million rows. Half of the answers were at least as fast:

| Question | PostgreSQL, only primary keys | with indexes | SQLite, only primary keys | with indexes |
|---|---|---|---|---|
| Open a record | 0.3 ms | 0.3 ms | 0.1 ms | 0.1 ms |
| Count its links | 31 ms | 0.4 ms | 63 ms | 0.2 ms |
| Follow 1,000 links | 33 ms | 3 ms | 65 ms | 3 ms |
| Follow a million links | 370 ms | 22 ms | 380 ms | 400 ms |
| List all records by name | 390 ms | 43 ms | 380 ms | 41 ms |
| Search for what isn't there | 130 ms | 43 ms | 380 ms | 370 ms |
| Search for a part of 280 names | 140 ms | 45 ms | 380 ms | 380 ms |
| Search for a word that is in every name | 990 ms | 980 ms | 1,560 ms | 1,570 ms |
| The same, the next page | 1,160 ms | 1,150 ms | 2,330 ms | 2,340 ms |
| Ask for a text in an attribute | 380 ms | 380 ms | 240 ms | 240 ms |
| Ask for records with at least 900 links | 680 ms | 540 ms | 590 ms | 300 ms |
| Ask for records without a link | 760 ms | 230 ms | 760 ms | 350 ms |
| Count records per site | 130 ms | 130 ms | 550 ms | 550 ms |
| Average of a number, per month | 440 ms | 440 ms | 1,670 ms | 1,660 ms |
| The same, per site and month | 720 ms | 730 ms | 2,280 ms | 2,210 ms |
| Show all records on the map | 140 ms | 130 ms | 510 ms | 520 ms |
| Find a path of up to 4 links | 70 ms | 1 ms | 160 ms | 1 ms |

A snapshot of the same database, with four million links, took 10 seconds from PostgreSQL and 12 from SQLite, and wrote a file of 1.3 GB. It needed about 100 MB of memory, and for SQLite another 100 MB in a second process. A tenth of the rows needed nearly as much, so memory hardly grows with the data.

**Many people at once.** Fifty people asked without a pause, with the indexes below. They opened records, followed links, searched for names and listed records.

| Rows | PostgreSQL, 95% within | SQLite, 95% within |
|---|---|---|
| 100,000 | 0.3 s | 0.5 s |
| 1,000,000 | 1.2 s | Nearly every search ran out of time |

**Memory.** Up to four processes read an SQLite file in a live view, and they sort in memory. With a million rows, each of them needed up to 200 MB.

`bun bench/databases.ts` measures SQLite on your own computer, and `sh packaging/ci/postgres.sh bun bench/databases.ts` PostgreSQL as well.

### Indexes that help

**Links.** Every column that points at another table needs an index. Django makes them by itself:

```sql
CREATE INDEX ON lab_antibody (target_id);
```

**Long lists by name**, in PostgreSQL and in SQLite:

```sql
CREATE INDEX ON lab_antibody (lower(name) COLLATE "C", id);
CREATE INDEX antibody_by_name ON lab_antibody (lower(name) COLLATE BINARY, id);
```

**Search**, in PostgreSQL. The first index is for the columns that the mapping uses as `name` and `code`. The others are for names with letters outside the English alphabet, one for each of these columns:

```sql
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX ON lab_antibody USING gin (lower(name) gin_trgm_ops, lower(catalogue_number) gin_trgm_ops);
CREATE INDEX ON lab_antibody (id) WHERE octet_length(name) > char_length(name);
CREATE INDEX ON lab_antibody (id) WHERE octet_length(catalogue_number) > char_length(catalogue_number);
```

Run `ANALYZE` afterwards. SQLite has no index that helps to search inside a name.

## What we tested

A live view and a release of the same data get the same questions, and have to give the same answers: every record, link, search, path and definition, thousands of questions with conditions, and numbers and places with the records behind each. The databases are a lab as Django would make it, one with composite keys, reserved words and circular links, one with classes within classes, one with coordinates and words among numbers, and two that are linked.

Other tests try to write, to find prohibited text and hidden databases, and to smuggle in SQL. All of them run on PostgreSQL 16, MySQL 8 and SQLite 3.54 whenever something changes. On a Mac, Procyon uses the SQLite of the system, and there we tested 3.51.

Not tested: MariaDB, other versions of PostgreSQL and MySQL, and how fast MySQL answers.
