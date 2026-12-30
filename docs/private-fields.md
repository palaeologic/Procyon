# Private fields stay out

Procyon can read a Django project, a database or a GraphQL API. In all three, **a field is left out when its name says that it holds a password, a secret, a token, a key, a session or an e-mail address, until you ask for it.** You are told how many fields that concerns.

| Stays out | Is read |
|---|---|
| `password_hash`, `pwd`, `client_secret`, `access_token`, `api_key`, `apiKey`, `session_id`, `contact_email` | `secretion_level`, `secreted_cytokine`, `salt_mm`, `keywords` |

The rule looks at whole words, so a secretion is no secret. It knows names and nothing else. It can't tell that a field called `remarks` holds something personal, so look at your fields before you give the result to anyone.

| Way in | To read such a field anyway |
|---|---|
| [Django project](django.md) | Name it: `python manage.py procyon_export lab lab.Supplier.contact_email`. A model whose own name sounds private, such as `ApiToken`, stays out in the same way, and so does a field that a package keeps encrypted |
| Database | Let `bun run import` write its mapping with `--write-mapping mapping.json`, add the column to the class, and import again with `--mapping mapping.json` |
| [GraphQL API](graphql-import.md) | Add `--also Supplier.contactEmail` |

The rule doesn't apply to files that you made yourself, such as tables saved from a spreadsheet or an ontology. What is in them is read.
