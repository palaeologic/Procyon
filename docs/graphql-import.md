# Explore a GraphQL API

If you can reach the GraphQL API of a project, but not its code or its database, Procyon can read that:

```sh
bun run open https://lab.example.org/graphql
```

It asks the API which types it has, reads every list from beginning to end, and opens the result as a graph. It only ever sends queries, so it can't change anything. To try it, start the API of the [example lab](../examples/django-lab) and open `http://127.0.0.1:8000/graphql`.

To keep the result, give the API a name and write a file:

```sh
bun run import lab=https://lab.example.org/graphql --to lab.nt
bun run open lab.nt
```

**Can you run commands in a Django project?** Then use [its export](django.md) instead. It knows the names, descriptions and links as they were meant, shows one moment, and is faster.

## Sign in

Write the header that the API needs into a file, one on each line, and keep that file to yourself:

```
Authorization: Bearer 1234567890
```

```sh
bun run open https://lab.example.org/graphql --headers headers.txt
```

If one header is enough, you can put it into the environment variable `GRAPHQL_AUTHORIZATION` instead. There is no option for the header itself, because everyone who uses the same computer can read what others type on the command line.

Headers are never shown, and go to this one address only. If the API sends Procyon on to another address, it stops and tells you which one. An API on another computer needs `https://`.

- **A Django project where you sign in on a page.** Sign in with your browser and copy the values of the cookies `sessionid` and `csrftoken`. The file then needs three lines: `Cookie: sessionid=…; csrftoken=…`, `X-CSRFToken: …` with the second value again, and `Referer: https://lab.example.org/` with the address of the project.
- **A certificate from your own organisation.** Name the file with the certificate of its authority in the environment variable `NODE_EXTRA_CA_CERTS`.

## What it reads

Every list at the top of the API that needs no arguments: whole lists, pages with `first` and `after`, and pages with `limit` and `offset`. If two lists have the same kind of record, it reads the one that is called like the type. You get what the API shows to you, which can be less than there is.

Classes without such a list are read where others link to them. Whatever Procyon couldn't read, it counts and names at the end.

`--only Antibody,Marker` reads these classes and no others. [Fields whose names sound private](private-fields.md) stay out until you ask for them, for example with `--also Supplier.contactEmail`.

## What becomes what

| In the API | In Procyon |
|---|---|
| Type whose records have an `id`, or else a field declared as `ID!` | Class |
| Text, number, date or enum | Attribute. For an enum it takes the description if that is a short name, and "On leave" for `ON_LEAVE` otherwise |
| Field that leads to such a type, or to a list of them | Link |
| Something small without an `id`, such as an amount with its currency | Attributes of the record that has it, such as "Price currency" |
| Interface or union that a link leads to | Broader class |
| `name`, `title`, `label` and the like | Name of the record. If it has none, its code, or else "Antibody 42" |
| `code`, `accession`, `catalogueNumber`, `geneSymbol`, `slug` and the like | Short code |
| `description` | Text under the name |
| `synonyms`, `aliases`, `otherNames` | "Also called" |

Many APIs show a link from both ends: an antibody has a target, and a marker has antibodies. Procyon keeps one of the two if they say exactly the same, and names the other at the end.

## What to expect

An API shows one page after another. If the data changes meanwhile, the result can mix old and new, and a record can be missing. The example lab with 20,000 samples took 6 seconds on a laptop, with the API on the same computer. An API that makes a query for every link takes much longer.

Procyon asks for up to 100 records at once, and for fewer if the API refuses that many. It waits up to a minute for each answer. When the API is busy or the connection breaks, it tries again three times.

## If it doesn't work

| Message | What to do |
|---|---|
| `The API wants you to sign in` | See [above](#sign-in). Django also answers like that when the token against forged requests is missing |
| `introspection is switched off` | The API keeps its types to itself. Ask whoever runs it to switch that on for you |
| `doesn't answer like a GraphQL API` | Check the address. Many APIs live at `/graphql`, some only with a slash at the end |
| `lists that the API refused` | You may need more rights for these lists. The rest was read |
| `lists that need an argument` | Procyon can't guess what to ask for |
| `lists in pages of a kind that Procyon doesn't know` | It knows pages with `first` and `after`, and with `limit` and `offset`. For anything else, use the project's own data if you can |
| `lists that the API broke off` | The API returned an error in the middle of a list, even for a single record. Everything before that is there |
