# Container image

This folder holds a recipe for running Procyon in a container. **Nobody has built or run the image yet.** Its files, their digests and the libraries they need are checked, and so are both Compose files. Whether the server starts and stays healthy inside the container is still to be tested.

Procyon publishes no image. You build your own.

## What is in the image

The image starts empty (`FROM scratch`), so there is no Linux distribution, shell or package manager in it.

| Path | Content |
|---|---|
| `/bun` | Bun for Linux with musl, the unmodified official file |
| `/lib` | The three libraries Bun needs: musl, libgcc_s and libstdc++, unmodified from Alpine Linux |
| `/app/web` | The built interface |
| `/app/server` | `host.js` and `worker.js`, or in the demo image `demo.js` and `worker.js` |
| `/app/health.js` | The health check |
| `/usr/share/licenses/procyon` | The licence, the third-party notices and this file |

It runs as user 65532, never as root. The Compose files also make the root file system read-only, drop every capability, forbid new privileges, limit memory and processes, and give `/tmp` 16 MB.

## Build the demo

You need Bun 1.5.0, Python 3.10 or newer, `curl`, and Docker with BuildKit.

```sh
bun install --frozen-lockfile
bun run build
bun run notices --check
python -m release publish demo/release-1.json --to .local/releases
python -m release publish demo/release-2.json --to .local/releases
python packaging/prepare.py
docker compose up --build
```

[CONTRIBUTING.md](../CONTRIBUTING.md) explains how to set up Python for `python -m release`. Don't give an image to anyone while `bun run notices --check` fails.

`prepare.py` downloads the files pinned in [runtime.json](runtime.json), compares each with its SHA-256, checks that every library they ask for is there, and collects the content of the image in `.local/oci`. It keeps the downloads in `.local/downloads`. It builds and runs nothing itself. To make an image for another architecture, pass `--arch arm64` or `--arch amd64` and build for the same platform. The build stops if the two don't match.

The demo prints its one-time sign-in links on the console and listens on `http://127.0.0.1:8061`, reachable from your own computer only.

- The container's user has to be able to read `.local/releases`. On Linux, check that others may read those files.
- With Docker Engine older than 28.0.0, computers on the same local network can reach ports published on the loopback address ([Docker's warning](https://docs.docker.com/engine/network/port-publishing/)). Update Docker before you use this for anything but the demo.
- The `amd64` build of Bun is the standard one, which needs a processor with AVX2.

## Build for a real deployment

[compose.host.yaml](compose.host.yaml) is an example to copy and change. [docs/deploy.md](../docs/deploy.md) explains every setting. The host image doesn't contain the demo.

## Sources, and how to relink

Some files in the image are under licences that give you the right to change them and use the result. [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) has the texts. The links here lead to the exact versions.

| Part | Licence | Source |
|---|---|---|
| WebKit (JavaScriptCore), inside Bun | LGPL 2.0 and 2.1 or later, and BSD | [oven-sh/WebKit at 98ba5155](https://github.com/oven-sh/WebKit/tree/98ba5155977261a0fdb17431816ab17b7fff031b) |
| TinyCC, inside Bun | LGPL 2.0 or later | [oven-sh/tinycc at 05f0fafa](https://github.com/oven-sh/tinycc/tree/05f0fafaa3be31e31d7b4b5c17dc60f62c991171) |
| The MPL parts of Bun | MPL 2.0 | Linked one by one in [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) |
| Everything else in Bun | See the notices | [oven-sh/bun at bun-v1.5.0](https://github.com/oven-sh/bun/tree/bun-v1.5.0) |
| libgcc_s and libstdc++ | GPL 3.0 or later, with the GCC Runtime Library Exception 3.1 | [GCC 15.2.0](https://gcc.gnu.org/pub/gcc/releases/gcc-15.2.0/gcc-15.2.0.tar.xz), with [Alpine's patches and build script](https://github.com/alpinelinux/aports/tree/7fa6e7fd3465c5ff89cc33a56d20bf4d59105aaf/main/gcc) |
| musl | MIT | [musl 1.2.5](https://musl.libc.org/releases/musl-1.2.5.tar.gz), with [Alpine's patches and build script](https://github.com/alpinelinux/aports/tree/0792e2389e1ab4afe2d114bcc3daabcafe0931c3/main/musl) |

**To change WebKit or TinyCC**, build Bun again. Bun's own licence file gives these steps for WebKit:

```sh
git clone --branch bun-v1.5.0 https://github.com/oven-sh/bun
cd bun
git clone https://github.com/oven-sh/WebKit vendor/WebKit
bun sync-webkit-source   # checks out the version that this Bun uses
# change what you like in vendor/WebKit
bun run build:local
```

That makes a debug build. `bun run build:release:local` makes a release build. For TinyCC, clone the version in the table and run `bun scripts/build.ts --profile=release --local-deps=tinycc=PATH`. The result has to be a Linux build for musl. We have not tried these steps ourselves.

**To change libgcc_s, libstdc++ or musl**, build the Alpine package from the links above with Alpine's `abuild`. Bun loads these libraries when it starts, so a compatible file with the same name is enough.

**To use your version**, run `prepare.py`, replace the file in `.local/oci/linux-<arch>/`, and build the image. Nothing in Procyon checks the files again after that.

**If you give an image to others**, these licences also bind you. Pass on the notices, which are already in the image, and offer the matching sources from the same place as the image. Keep your own copy of the sources: Alpine and others may remove old versions.

## Updating the pinned files

Alpine removes a package from its server as soon as it publishes a newer one, so `prepare.py` will at some point fail with "Can't download". A copy in `.local/downloads` keeps working. To move to the newer package:

1. Find the version in [Alpine's package list](https://pkgs.alpinelinux.org/packages?branch=v3.23), and download the file for both architectures.
2. Check that it is genuine. `apk verify FILE.apk` does so on any Alpine system.
3. Put the new version, addresses and SHA-256 digests in `runtime.json`. The `commit` line in the package's `.PKGINFO` gives the address of its source.
4. Update the table above, run `python packaging/prepare.py --check` for both architectures, then `bun run notices`.

A new version of Bun also needs a new look at the code inside it. [docs/licences.md](../docs/licences.md#updating-bun) explains how.
