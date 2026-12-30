# Explore a Django project

One command turns the models and records of a Django project into a file, and Procyon opens that file as a graph. You don't have to know anything about graph formats, and nothing in your project changes.

In your project, where `lab` is the name of one of its apps:

```sh
python manage.py procyon_export lab --output ~/lab.nt
```

In the folder of Procyon, once that is [set up](../README.md#set-it-up):

```sh
bun run open ~/lab.nt
```

To try it without a project, use the [example](../examples/django-lab), a small lab with PostgreSQL or SQLite and a GraphQL API.

## Install it

Copy the folder [procyon_django](../integrations/django/procyon_django) into your project, beside `manage.py`. Or install it with pip:

```sh
pip install "git+https://github.com/palaeologic/Procyon#subdirectory=integrations/django"
```

Then add it to your settings:

```python
INSTALLED_APPS = [
    # …
    "procyon_django",
]
```

It needs Python 3.10 or newer and nothing besides Django, and it brings no models and no migrations. Tested with Django 4.2, 5.2 and 6.1 on SQLite and on PostgreSQL 16 with psycopg 3.

## Choose what to export

| Command | Exports |
|---|---|
| `procyon_export lab` | Every model of the app `lab` |
| `procyon_export lab.Antibody lab.Marker` | These two models |
| `procyon_export lab --exclude lab.Donor lab.Experiment.notes` | The app without this model and this field |
| `procyon_export lab lab.Supplier.contact_email` | The app and this field, which would stay out otherwise |

Nothing is exported unless you name it, so nobody exports the user accounts in `auth` by accident. At the end the command says how many records it wrote, what it left out, and why.

The file appears only when everything is in it. Without `--output`, the command writes to the terminal or wherever you send that. `--title TEXT` sets what Procyon calls the data, and [`--base`](#addresses-that-stay-the-same) sets the addresses.

## What stays private

**A field or model is left out when its name says that it holds a password, a secret, a token, a key, a session or an e-mail address, until you name it.** [The same rule](private-fields.md) applies to databases and APIs. Fields that a package keeps encrypted stay out in the same way.

- What was left out doesn't get into the file in some other way. A record is called what `str()` makes of it. If that would use a field or a model that was left out, the record gets a plain name instead, such as "Sample 42". The command doesn't even read those fields.
- The command only reads. On PostgreSQL the database enforces this, because everything happens in one read-only transaction.
- Messages name models, fields and numbers, and never quote your data.

Look at your models before you give the file to anyone, and use `--exclude` for whatever else is personal.

## What becomes what

| In Django | In Procyon |
|---|---|
| Model | A class. `verbose_name` is its name, and the first paragraph of its docstring says what it means. Without a docstring, `db_table_comment` does |
| Field | An attribute, named by `verbose_name` and explained by `help_text` or `db_comment` |
| `ForeignKey`, `OneToOneField`, `ManyToManyField`, `GenericForeignKey` | A link, if the other model is exported too |
| `through` model | A class of its own with two links. The direct link is there as well |
| Model that inherits from another one with a table | A narrower class. The record is there once, with the fields of both |
| Abstract model, proxy model | No class. Their fields and records belong to the real model |
| `choices` | The text that people see, such as "IgG2a" and not `igg2a` |
| Date and time | In the time zone of the project |
| List, in an `ArrayField` or a `JSONField` | One value for each entry |
| Other JSON | Its text. The rule about private names applies to the names in it too |
| Range, such as `DateRangeField` | Text, such as "[2026-01-01, 2026-02-01)". An end beside a round bracket is not part of the range |
| `DurationField` | Text, such as "1 day, 2:00:00" |
| File or image | Its name, not its content |
| Empty value, automatic key | Nothing |
| `BinaryField`, and kinds of fields that Procyon has no form for | Left out, and the command says so. Tags of django-taggit come along if you export the app `taggit` too |

These fields have a place of their own:

| Shown as | Comes from |
|---|---|
| Name | `str()`. If the model has no `__str__`, the first short text field that isn't empty, a name or title before others. Otherwise "Sample 42" |
| Short code, beside the name and found by the search | A unique text field with a name such as `code`, `accession`, `gene_symbol`, `identifier`, `reference`, `barcode` or `catalogue_number`, or else a unique `SlugField` |
| Text under the name | A text field called `description` |
| "Also called", found by the search | A field called `synonyms`, `aliases`, `other_names`, `alternative_names` or `also_known_as` |

You get the records that the model's default manager shows, as `dumpdata` does. If a manager hides deleted records, they stay out, and so do links to them.

If you know GraphQL, you can use it in Procyon too. [Its names](query.md#names) come from your models: `CellType` becomes `cellTypes`, and `catalogue_number` becomes `catalogueNumber`.

The better your models explain themselves, the more people see in Procyon. A `help_text` that says what a field means helps them as much as it helps in Django's admin.

## Addresses that stay the same

Every record gets an address, such as `https://lab.example.org/id/Antibody-42`. It doesn't have to lead anywhere. Procyon recognises the record by it when you export again, for example to show what changed. Choose the part in front once, best with a domain of yours, and keep it:

```sh
python manage.py procyon_export lab --base https://lab.example.org/ --output lab.nt
```

Without `--base`, the addresses start with `https://example.org/` and the name of your project. That is fine for a look.

## Let Procyon draw conclusions

Procyon can work out what follows from your records, and say why. Write rules for that into a text file, and open it together with the export:

```sh
bun run open lab.nt lab.rules
```

In the example, a sample of Th1 cells is also a sample of T cells, because of [this rule](../examples/django-lab/lab.rules). [Your own rules](reasoning.md#your-own-rules) explains how to write them. In a file for a Django project:

- `PREFIX` says where the names come from: your `--base`, followed by `terms#`, such as `PREFIX : <https://lab.example.org/terms#>`.
- `:Sample` is the model `Sample`, and `:Sample_cell_type` its field `cell_type`. If another app has a model of the same name, they are called `:lab_Sample` and `:lab_Sample_cell_type`.
- A field that a model inherits from another one with a table goes by the name of that other model.

You can open an ontology together with the export, so that your records meet what is known about them. The example does this with [an ontology about immune cells](../examples/django-lab/README.md#6-bring-in-an-ontology).

## Size and speed

The export reads one record after another and doesn't keep them, so memory stays the same however many there are. The number of queries depends on your models and never on the number of records. If `str()` follows foreign keys, the export joins those tables. A name that needs a query of its own, for example because it counts something, isn't used.

With PostgreSQL on an Apple silicon laptop, 200,000 samples of the example lab took 8 seconds and 70 MB of memory, and gave a file of 255 MB.

On PostgreSQL and SQLite the file shows your data at one moment, even if others change it meanwhile. We haven't tried other databases. If your settings contain `DISABLE_SERVER_SIDE_CURSORS`, Django loads each table at once, and memory grows with it.

## Keep it up to date

Start Procyon with `--every`, and it looks at the file again that often:

```sh
bun run open lab.nt lab.rules --every 10s
```

Whenever you have exported again, the page says so and offers to show what is new, and each record can tell you what changed. If a file can't be read, the terminal says why and everything stays as it was.

## Share it with others

`bun run open` is for you alone, on your own computer. To publish the data for others, turn the file into a release:

```sh
python -m release draft lab.nt --into lab-release
python -m release publish lab-release/release.json
```

To do that every night, let a scheduler run the export and then one command, each time with a new folder. Your readers get a new version only if something is different:

```sh
python -m release draft lab.nt lab.rules --into lab-release-0231 --to /srv/procyon/releases
```

[Release](release.md) explains the files in that folder, what is checked, and how to go back to an earlier version. [Deploy](deploy.md) is about the server and who may see what.

## If it doesn't work

| Message | What to do |
|---|---|
| `This project has no lab.Antibdy` | Check the spelling. Apps go by their label, which is the last part of their name in `INSTALLED_APPS` unless they set another one |
| `lab.Antibody can't be read (ProgrammingError)` | The table doesn't fit the model. Run `python manage.py migrate`, or leave the model out with `--exclude` |
| Many records are called "Sample 1", "Sample 2" | The command says why. Often `str()` uses a model that you haven't exported. Name that model too |
| Procyon shows your models instead of your records | That happens when there are many more models than records. Add `--show instances` to `bun run open` |
| Links are missing | The other model isn't exported, or the record at the other end is missing or hidden. The command lists both |
| `lab.rules line 6: a relationship that the ontology doesn't declare` | The rule uses a field that isn't in the export. Check its spelling, and the address after `PREFIX` |

## Other ways to the same data

If you can't run commands in the project, or want to see every change at once, Procyon can read the data from elsewhere. It gets less that way.

| Read | With | What you get |
|---|---|---|
| The database | `bun run open postgres://localhost/lab` | The same records, but with the words of the tables. A record is called by one of its columns, and an isotype is `igg2a` and not "IgG2a" |
| The database, live | `bun run open --live postgres://localhost/lab` | The same, without a copy. Procyon asks the database for every answer, so a change is there at once. Rules don't apply. [More about both](databases.md) |
| The GraphQL API | `bun run open https://lab.example.org/graphql` | What the API shows. [More about this](graphql-import.md) |
