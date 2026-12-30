# A Django project as a graph

A small Django project to try and to learn from. It has models, a GraphQL API made with [Graphene](https://docs.graphene-python.org/projects/django/), and data in SQLite or PostgreSQL. In a few minutes you load it, change something through the API, and look at the result in Procyon.

The project is about an immunology teaching lab with its cell types, markers, antibodies, experiments and samples. The lab, its suppliers and its measurements are made up. What it says about cells is textbook knowledge, simplified for teaching.

You need Python 3.10 or newer on macOS or Linux, and `curl`.

## 1. Set it up

From the top folder of this repository:

```sh
cd examples/django-lab
python3 -m venv .venv
.venv/bin/pip install --require-hashes --only-binary=:all: --no-deps -r requirements.txt
.venv/bin/pip install --require-hashes --no-deps --no-build-isolation --use-pep517 -r requirements-source.txt
.venv/bin/python manage.py migrate
.venv/bin/python manage.py load_example
```

The second `pip` command builds `promise`, a package that Graphene needs and that only exists as source. The data is now in the file `lab.sqlite3`. To use PostgreSQL instead, see [below](#with-postgresql).

## 2. Ask the API

```sh
.venv/bin/python manage.py runserver
```

Leave that running and open a second terminal in the same folder. Is there an antibody that finds the marker CCR3?

```sh
curl http://127.0.0.1:8000/graphql --header 'Content-Type: application/json' --data '{
  "query": "query ($name: String) { markers(search: $name) { id name antibodies { edges { node { clone } } } } }",
  "variables": { "name": "CCR3" }
}'
```

There is none, and the marker's `id` is 22:

```json
{"data":{"markers":[{"id":"22","name":"CCR3","antibodies":{"edges":[]}}]}}
```

## 3. Change something

This mutation adds the antibody:

```sh
curl http://127.0.0.1:8000/graphql --header 'Content-Type: application/json' --data '{
  "query": "mutation ($number: String!, $clone: String!, $target: ID!, $amount: Decimal!) { createAntibody(catalogueNumber: $number, clone: $clone, target: $target, host: MOUSE, isotype: IGG1, concentration: $amount) { antibody { id } errors { field messages } } }",
  "variables": { "number": "LAB-4", "clone": "own-4", "target": "22", "amount": "0.50" }
}'
```

```json
{"data":{"createAntibody":{"antibody":{"id":"QW50aWJvZHk6MzI="},"errors":[]}}}
```

Send the same again, and the API says what is wrong and saves nothing, because each catalogue number exists once.

## 4. See it as a graph

```sh
.venv/bin/python manage.py procyon_export lab --output lab.nt
```

The command only reads. It lists what it exported, and says that it left out the e-mail addresses of the suppliers. Procyon opens the file. If you haven't set up Procyon yet, [do that first](../../README.md#set-it-up).

```sh
cd ../..
bun run open examples/django-lab/lab.nt
```

Open the link that it prints. Then:

- **Search** for `LAB-4`. That is your new antibody. Follow its link to the marker, and from there to the cells that carry it.
- **Explore** from "Th1 cell". It secretes interferon gamma, which acts on macrophages, which secrete interleukin 12, which acts on helper T cells.
- **Ask** "Which Marker records have no antibody?" Before your mutation there were four. Another one that works is "Which experiments have at least 4 antibodies?"
- **Query** the same data in GraphQL, with the names you know from the models: `{ antibodies(search: "LAB") { records { label target { records { label } } } } }`

When the data changes, export it again. If you started Procyon with `--every 10s` at the end of the command, the page then offers to show what is new. [docs/django.md](../../docs/django.md) explains how to do this with a project of your own.

## 5. Let Procyon draw conclusions

The sample `S-0401` holds Th1 cells. These are a type of helper T cell, and those are a type of T cell, so it is a sample of T cells too. No row in the database says that. [lab.rules](lab.rules) lets Procyon work it out:

```
IF   { ?sample :Sample_cell_type ?type . ?type :CellType_parent ?broader }
THEN { ?sample :Sample_cell_type ?broader }
```

Press Ctrl+C, and open the export together with the rule:

```sh
bun run open examples/django-lab/lab.nt examples/django-lab/lab.rules
```

Search for `S-0401` and follow "Cell type". Two of the three links are dashed, because Procyon calculated them. Choose the one to "T cell" and then **Why?** to see which records and which rule it follows from. [Your own rules](../../docs/reasoning.md#your-own-rules) explains how to write one.

## 6. Bring in an ontology

Where do the cells mature that an antibody finds? The database doesn't say. The ontology in [immunology.ttl](../immunology.ttl) does, but it knows nothing about your antibodies. Both name the gene of each molecule, so a rule can tell when they mean the same one:

```
IF   { ?marker lab:Marker_gene_symbol ?gene . ?molecule :geneSymbol ?gene }
THEN { ?marker owl:sameAs ?molecule }
```

[immunology.rules](immunology.rules) has this rule, and a second one that says which cells carry the marker. Open the three files together:

```sh
bun run open examples/django-lab/lab.nt examples/immunology.ttl examples/django-lab/immunology.rules
```

Search for `Anti-CD3 Q3-17`, choose **Find a path**, and then "Thymus". The antibody finds CD3, naive CD4 T cells express CD3, and they mature in the thymus. The link in the middle is dashed, because it follows from both sources. **Why?** shows how. The first fact there has a **Why?** of its own, and that names the two: the marker CD3 of "Immunology teaching lab" and the molecule CD3 of "Immunology, a teaching example" have the same gene symbol.

## 7. Read the API instead

If you could reach only the API and not the project, Procyon would still get nearly all of it. With `runserver` running in the other terminal:

```sh
bun run open http://127.0.0.1:8000/graphql
```

[docs/graphql-import.md](../../docs/graphql-import.md) explains what it reads and how to sign in.

## 8. See a change at once

Procyon can also look into the database itself. With `--live` it keeps no copy and asks the database for every answer:

```sh
bun run open --live sqlite:examples/django-lab/lab.sqlite3
```

Send the mutation from step 3 again, now with the catalogue number `LAB-5`, and search for that. It is there without another export. In return, you see the words of the tables, such as `igg1`, and not those of your models, and rules don't apply.

## With PostgreSQL

Create an empty database, and put its address into the environment before you run `migrate`, `load_example` and the other commands:

```sh
createdb lab
export LAB_DATABASE_URL=postgres://localhost/lab
```

In step 8, use this address in place of the one that starts with `sqlite:`. If the server wants a password, Procyon takes it from the environment variable `PGPASSWORD`.

In general the address is `postgres://user:password@host:5432/name`. Leave the password out if it is in your [`~/.pgpass`](https://www.postgresql.org/docs/current/libpq-pgpass.html). For a server on another computer, add `?sslmode=verify-full`.

The PostgreSQL driver, psycopg, needs `libpq`, which comes with PostgreSQL. If it says that `libpq` is missing, run `sudo apt install libpq5` on Debian or Ubuntu. On a Mac, add the folder that holds `pg_config` to your `PATH`.

## What is where

| File | Content |
|---|---|
| [lab/models.py](lab/models.py) | The models. Procyon takes its words from here |
| [lab/schema.py](lab/schema.py) | The API: queries with filters and pages, and two mutations that check what they are given |
| [lab/views.py](lab/views.py) | Why this API is safe without CSRF tokens |
| [lab/example.py](lab/example.py) | The records |
| [lab.rules](lab.rules), [immunology.rules](immunology.rules) | The rules |
| [lab/tests](lab/tests) | Tests for the API, the export, the rules and the records |

The API has no sign-in, so keep it on your own computer, where `runserver` puts it. It also leaves out GraphiQL, Graphene's page for writing queries, because that page loads its code from other servers.

`sh test.sh` runs the tests here, those of the export, and one that compares both ways into Procyon. From the top folder, `sh packaging/ci/postgres.sh sh examples/django-lab/test.sh` runs them on a PostgreSQL that is there only for the test.
