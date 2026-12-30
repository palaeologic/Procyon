# Deploy Procyon

This page is for whoever runs Procyon for an organisation. To try it on your own computer, use the demo in [CONTRIBUTING.md](../CONTRIBUTING.md#set-up) instead.

A deployment has these parts. You bring the ones in the second half of the table.

| Part | What it does |
|---|---|
| Release step, `python -m release` | Turns RDF files into a checked version in a folder. Runs offline, wherever your data is prepared |
| Server, `host.js` | Reads that folder, signs people in, checks access and answers |
| Identity provider | Signs people in with OpenID Connect |
| Access catalog or permission service, optional | Says who may see which graphs. Without one, everyone who signs in sees everything |
| Reverse proxy | Accepts HTTPS and passes requests on |
| PostgreSQL, optional | Keeps saved views |

## Install

```sh
bun install --frozen-lockfile
bun run build
```

Copy `dist/` to the server, keeping `dist/web` and `dist/server` side by side, install Bun 1.5.0 there, and start it with the settings below:

```sh
bun dist/server/host.js
```

Run it as a user of its own that can read its files and change none of them. [packaging/README.md](../packaging/README.md) describes a container instead, and [packaging/compose.host.yaml](../packaging/compose.host.yaml) is an example with every setting in place. That image has not been built or run yet.

**Memory.** An index of two million facts takes about 230 MB, and up to 1.1 GB for a moment while it loads. [Performance](performance.md#memory) has a rule of thumb. People with the capability `query` need more: SPARQL loads the released RDF into a process of its own for each exact set of graphs. For 100,000 records with their proofs that takes about 1.1 GB, and one query can use as much again. Up to four sets are loaded at once, and each is dropped after five minutes without a query. Up to four processes read a live SQLite file. With a million rows, each of them needs up to 200 MB. Leave room for all of this if you limit the memory.

**Run one instance per address.** Sessions are kept in memory, so a second instance behind the same address doesn't know who signed in at the first. A restart signs everyone out.

## Settings

All settings are environment variables. The server doesn't start if one is missing, wrong or misspelt. It names the setting and never prints its value.

| Setting | Needed | Meaning |
|---|---|---|
| `PROCYON_ORIGIN` | Yes | Address that readers type, such as `https://explorer.example.org`. HTTPS, no path, no slash at the end |
| `PROCYON_LISTEN` | | Address and port to listen on. Default `127.0.0.1:8060` |
| `PROCYON_ISSUER` | Yes | Issuer of your identity provider, exactly as the provider writes it |
| `PROCYON_ISSUER_ORIGINS` | | More HTTPS origins, separated by commas, if the provider keeps its token or key addresses elsewhere. Every other address is refused |
| `PROCYON_CLIENT_ID` | Yes | Name under which the provider knows Procyon |
| `PROCYON_CLIENT_SECRET` | Yes | Its secret |
| `PROCYON_RELEASES` | Yes, or `PROCYON_LIVE` | Release directory |
| `PROCYON_LIVE` | Instead of `PROCYON_RELEASES` | File that names [live databases](databases.md#go-live-for-an-organisation) |
| `PROCYON_POLICY` | Yes | File that says what must never be shown |
| `PROCYON_PINS` | | File of approved releases. See [Approve releases](#approve-releases) |
| `PROCYON_ACCESS_FILE` | | Access catalog. See [Access](#access) |
| `PROCYON_ACCESS_URL` | | HTTPS address of your permission service, instead of the file |
| `PROCYON_ACCESS_TOKEN` | With the URL | Token that Procyon shows to that service |
| `PROCYON_DATABASE_URL` | | PostgreSQL address. Without it nobody can save views |
| `PROCYON_DATABASE_CA_FILE` | | Certificate of a private authority that signed the database's certificate |
| `PROCYON_TITLE` | | Name shown in the app. Default `Procyon` |
| `PROCYON_NOTICE` | | A sentence shown beside every link, about how to read the data |
| `PROCYON_ISOLATION` | | `dedicated` (default) or `workers`. See [Isolation](#isolation) |
| `PROCYON_SESSION_MINUTES` | | How long someone stays signed in, from 5 to 720. Default 60 |

**Secrets.** `PROCYON_CLIENT_SECRET`, `PROCYON_ACCESS_TOKEN` and `PROCYON_DATABASE_URL` can come from a file instead: add `_FILE` to the name and give a path, for example `PROCYON_CLIENT_SECRET_FILE=/run/secrets/client_secret`. Give one of the two, never both. Let only the server's user read the file.

**What needs a restart.** A new release, the file of approved releases, late and quarantine marks, and the access catalog apply while the server runs. The policy file and all other settings are read once, at the start.

## Sign-in

Register Procyon with your identity provider as a web application with a secret:

- Redirect address: `PROCYON_ORIGIN` followed by `/callback`, for example `https://explorer.example.org/callback`
- Flow: authorization code, with PKCE
- Scope: `openid`. Procyon asks for no name, email address or group

Procyon recognises a person by issuer and subject. The subject is the `sub` value that your provider gives them. Some providers use a different subject for each application, so look it up for this one.

If a private authority signed the provider's certificate, give Bun that authority's certificate with `NODE_EXTRA_CA_CERTS=/path/to/authority.pem`. The same goes for a permission service.

## Access

**Without access rules, everyone who can sign in may read every graph and use every feature.** That is the default, and the server's log says so when it starts. Your identity provider then decides alone who gets in, so check there who may use the application.

**With access rules, readers are separated by graph.** Give an access catalog or a permission service, never both. Procyon asks before every answer and once more before it sends it. If it gets no usable reply, the reader gets no data. A setting that is empty or only half there stops the server instead of opening everything.

### Access catalog

A JSON file that you keep outside the repository:

```json
{
  "v": 1,
  "roles": {
    "reader": ["read"],
    "analyst": ["read", "save", "share", "export", "history"]
  },
  "audiences": {
    "standard": ["definitions", "set-a", "set-a-calculated"]
  },
  "people": [
    {
      "issuer": "https://login.example.org",
      "subject": "00u1example",
      "roles": ["analyst"],
      "audiences": ["standard"]
    }
  ]
}
```

- An audience lists **exact graph ids** from your release configuration. A record graph also needs its ontology, and conclusions need every record graph that they rest on too. If something is missing, the graphs that rest on it stay hidden. The `audience` in a release never gives anyone access.
- Someone who isn't listed, is listed twice, or has a role or audience that isn't defined gets no data.
- If the file isn't valid, nobody gets data until it is. Write a new file next to the old one and rename it over it, so that the server never reads half a file.

| Capability | Lets someone |
|---|---|
| `read` | See anything at all. The others do nothing without it |
| `save` | Save views |
| `share` | Share a saved view |
| `export` | Export what they see |
| `history` | See what changed between versions |
| `propose` | Write change proposals |
| `query` | Ask in [SPARQL and GraphQL](query.md), and create tokens for programs that do. They see the addresses (IRIs) of the records and graphs they may read, which the app doesn't show |

### Permission service

If your organisation already decides access elsewhere, give Procyon the address of a service that answers for it. Procyon sends a `POST` with `Authorization: Bearer <token>`:

```json
{ "v": 1, "issuer": "https://login.example.org", "subject": "00u1example" }
```

and expects status 200 with:

```json
{
  "v": 1,
  "issuer": "https://login.example.org",
  "subject": "00u1example",
  "graphs": ["definitions", "set-a", "set-a-calculated"],
  "capabilities": ["read", "save"],
  "revision": "2026-12-30.4",
  "expiresAt": "2026-12-30T12:05:00Z"
}
```

`revision` is a word of your own, up to 128 characters without spaces. `expiresAt` is in UTC and has to be more than 5 seconds away. The service has 1.5 seconds to answer. Redirects are not followed. Anything unexpected, an extra field included, means no data.

## Isolation

Procyon builds a separate index for each exact set of graphs that readers may see. This setting decides whether different sets may share one server.

**`dedicated`** serves one set. Only someone who may read every graph in this server's release gets data from it. Anyone else gets the same empty answer as a person without access. To use it, run one instance per set, each with an address, a release directory and a release configuration of its own. Use the same graph ids and versions in all of them.

**`workers`** serves all sets from one server. Each set has its own worker, index, memory and queue, but they share the computer's processors. A reader of one set could therefore notice that the computer is busy, and nobody can prove that such differences never reveal anything.

Use `dedicated` on separate computers if it matters that readers can't even guess at the activity of others. Use `workers` if keeping the data itself apart is enough.

## Reverse proxy and HTTPS

Browsers must reach Procyon over HTTPS. The server itself speaks plain HTTP and listens on the loopback address, so put a reverse proxy on the same computer. For example, with nginx:

```nginx
# Leaves out the part after "?", which holds a one-time code when someone returns from sign-in.
log_format procyon '$remote_addr [$time_local] $request_method $uri $status';

server {
    listen 443 ssl;
    server_name explorer.example.org;
    ssl_certificate     /etc/ssl/explorer.example.org.pem;
    ssl_certificate_key /etc/ssl/explorer.example.org.key;

    client_max_body_size 64k;
    access_log /var/log/nginx/procyon.log procyon;

    location / {
        proxy_pass http://127.0.0.1:8060;
        proxy_set_header Host $http_host;
    }
}
```

Both blocks belong inside `http`. We have not tested this example with nginx.

- **Pass the `Host` header on unchanged.** Procyon answers only to the name in `PROCYON_ORIGIN`. Everything else is "not found".
- Don't let the proxy store answers.
- Procyon limits what one signed-in person can ask for at a time. Limit requests per address in the proxy, above all for `/sign-in` and `/callback`.
- If the proxy is on another computer, the connection between the two is not encrypted. Protect it in another way, and let nobody else reach the port.

## Release data

[docs/release.md](release.md) describes the release configuration and every command. In short:

```sh
python -m release check release.json --to /srv/procyon/releases
python -m release publish release.json --to /srv/procyon/releases
python -m release status --to /srv/procyon/releases
```

`check` writes nothing. The server notices the new version by itself, builds the new index beside the old one, and switches when it is ready. If the new version isn't complete, intact and approved, the last good one stays and the log says why. The server's user needs to read the directory and must not be able to write to it.

**If you publish on another computer**, copy the folders `graphs/`, `rdf/` and `manifests/` first and `active.json` last. Copy it under another name and then rename it. Remove old files only after that.

### Approve releases

`PROCYON_PINS` names a text file with the releases that may go live, so that whoever can write to the release directory can't publish alone. It holds one manifest digest of 64 characters per line. Empty lines and comments after `#` are allowed.

```
# Approved on 30 December 2026
<64-character digest of the manifest>
```

`check`, `publish` and `status` print the digest after the word "manifest". Add it to the file before you publish: `check` with the same `--at` time as `publish` gives the same digest. If you publish first, the server keeps the last approved release until the digest is in the file. Keep the digests of the last releases too, or you can't roll back to them.

### Roll back

```sh
python -m release rollback --to /srv/procyon/releases
```

This makes the previous release live again. The directory keeps two earlier ones. A rollback changes nothing about access, saved views or quarantine.

## Remove access

| To | Do this | It works |
|---|---|---|
| Stop one person | Remove them from the access catalog, or from your permission service | With their next request. A permission service's answer can be up to 5 seconds old |
| Stop everyone from reading one graph | `python -m release quarantine GRAPH --to DIR` | With the next request, in every version, conclusions included |
| End all sessions and tokens | Restart the server | At once |

Closing someone's account at the identity provider is not enough: their session lasts until it ends by itself. Remove their access as well.

None of this takes back what someone has already seen or exported. A quarantined graph also stays in the release directory and in your backups until you delete it there.

## Saved views in PostgreSQL

Saved views hold the steps that lead to a picture, not its content. Procyon stores the digest of the owner's issuer and subject instead of a name.

An administrator creates the table once, from [server/views.sql](../server/views.sql), and gives the server a role with three rights:

```sh
psql --dbname procyon --file server/views.sql
```

```sql
CREATE ROLE procyon LOGIN PASSWORD '<long random password>';
GRANT SELECT, INSERT, DELETE ON procyon_views TO procyon;
```

The address looks like `postgres://procyon:<password>@database.example.org:5432/procyon`. Encode special characters in the password as in any web address. Options after a `?` are refused.

**The connection is always encrypted**, and the server's certificate must be valid for the name in the address. Turn on `ssl` in PostgreSQL and use `hostssl` in `pg_hba.conf`. For a certificate from a private authority, set `PROCYON_DATABASE_CA_FILE`. [packaging/ci/postgres.sh](../packaging/ci/postgres.sh) sets all of this up for a test and is short enough to read as an example.

One person can keep up to 100 views. To delete the views of someone who left, put their issuer and subject into this statement:

```sql
DELETE FROM procyon_views WHERE owner =
  encode(sha256(convert_to('["https://login.example.org","00u1example"]', 'UTF8')), 'hex');
```

## Watch it

- `GET /health` answers 200 while the process runs. Restart the server if it doesn't.
- `GET /ready` answers 200 once a checked release is loaded, and 503 otherwise. Send readers there only when it answers 200.

Both say only `{"ok":true}` or `{"ok":false}`, need no sign-in and work with any `Host` header.

The server writes one JSON object per line to its error output. No message holds a search, a label, an identifier from the data or a person.

| Event | Meaning |
|---|---|
| `started`, `not-started` | The start, or why it failed |
| `release-changed` | Another release or mark is live |
| `release-refused` | The live release can't be used. The last good one stays |
| `graphs-refused` | One of its graph files can't be used |
| `database-failed`, `database-back` | A [live database](databases.md#go-live-for-an-organisation) doesn't answer or its tables aren't what the mapping says, and later works again |
| `query-stopped` | A SPARQL query took too long or needed too much memory. Its process was ended and started again |
| `sign-in-refused` | Someone came back from the identity provider without a valid sign-in |
| `worker-stopped`, `answer-failed`, `request-failed` | Something went wrong inside. Please report it if it happens again |

Watch above all for `release-refused` and `graphs-refused`: readers still see data, but not the newest. With live databases, watch for `database-failed`: readers miss that database until it is back.

## Back up

Back up what you can't produce again:

- the RDF files and configuration that you publish from
- the policy file, the access catalog and the file of approved releases
- the table `procyon_views`, for example with `pg_dump --table procyon_views`
- the settings, with the secrets in the place where you keep secrets

Back up the release directory as well if you need to go back to an earlier release quickly. Copy `active.json` first and the folders after it, while no release is being published. `python -m release verify --to DIR` checks a restored copy.

Sessions are in memory only. There is nothing to back up.

## Upgrade

1. Read what changed, above all in `contract/` and `server/views.sql`.
2. Build the new version and run its tests.
3. Start it beside the old one with the same settings, but another port and address. A test address also has to be registered with the identity provider.
4. Check `/ready`, sign in, and look at a record you know.
5. Stop the old version and start the new one. Everyone has to sign in again.

Keep the old `dist/` until you are sure. To go back, start it again. A change that needs a new release format or another database table will say so.
