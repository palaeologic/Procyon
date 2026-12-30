"""Collect the files of the container image in .local/oci. Builds and runs nothing.

    python packaging/prepare.py [--arch arm64|amd64] [--downloads DIR]
    python packaging/prepare.py --check      check the pinned files only

packaging/runtime.json pins every downloaded file. packaging/README.md explains the rest.
Don't add an __init__.py here: this folder must not hide the Python package "packaging".
"""

import argparse
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
import platform
import shutil
import struct
import subprocess
import sys
import tarfile
import tempfile
import zipfile


HERE = Path(__file__).resolve().parent
REPO = HERE.parent
RUNTIME = json.loads((HERE / "runtime.json").read_text("utf-8"))
MACHINES = {"arm64": ("aarch64", 183), "amd64": ("x86_64", 62)}  # Linux name, ELF number
LICENCES = "usr/share/licenses/procyon/"


class Refused(Exception):
    """Something is missing or not what it should be. The message says what to do."""


def download(part, arch, downloads):
    """Read one pinned file, from `downloads` if it is there, and keep it for next time."""
    pin = RUNTIME[part]["downloads"][arch]
    kept = downloads / pin["url"].rsplit("/", 1)[1]
    # Alpine uses the same file name for every architecture.
    kept = kept.with_name(f"{arch}-{kept.name}")
    if kept.is_file():
        data = kept.read_bytes()
    else:
        result = subprocess.run([
            "curl", "--disable", "--fail", "--silent", "--show-error", "--location", "--max-time", "300",
            "--proto", "=https", "--proto-redir", "=https", pin["url"],
        ], stdout=subprocess.PIPE)
        if result.returncode:
            raise Refused(f"Can't download {pin['url']}. Alpine removes a package when it publishes "
                          "a newer one. See \"Updating the pinned files\" in packaging/README.md")
        data = result.stdout
    if sha256(data).hexdigest() != pin["sha256"]:
        raise Refused(f"{kept.name} doesn't have the SHA-256 in packaging/runtime.json. "
                      f"If it is in {downloads}, delete it and try again")
    if not kept.is_file():
        downloads.mkdir(parents=True, exist_ok=True)
        kept.write_bytes(data)
    return BytesIO(data)


def linkage(binary, machine):
    """Read which loader and libraries an ELF file asks for, without running it."""
    def read(layout, offset):
        return struct.unpack_from("<" + layout, binary, offset)

    if binary[:6] != b"\x7fELF\x02\x01" or read("H", 18)[0] != machine:
        raise Refused("A binary is not a 64-bit ELF file for this architecture")
    start, = read("Q", 32)
    width, count = read("HH", 54)
    headers = [read("IIQQQQQQ", start + width * i) for i in range(count)]
    loader, needed = None, set()
    for kind, _, offset, _, _, size, _, _ in headers:
        if kind == 3:  # PT_INTERP
            loader = binary[offset:offset + size - 1].decode("ascii")
        if kind == 2:  # PT_DYNAMIC
            entries = [read("QQ", i) for i in range(offset, offset + size, 16)]
            address = dict(entries)[5]  # DT_STRTAB
            names = next(at + address - virtual for tag, _, at, virtual, _, length, _, _ in headers
                         if tag == 1 and virtual <= address < virtual + length)
            for tag, value in entries:
                if tag == 1:  # DT_NEEDED
                    end = binary.index(b"\0", names + value)
                    needed.add(binary[names + value:end].decode("ascii"))
    return loader, needed


def runtime(arch, downloads):
    """Return Bun and the libraries it needs as {path in the image: bytes}, and the libc link."""
    abi, machine = MACHINES[arch]
    loader, libc = f"ld-musl-{abi}.so.1", f"libc.musl-{abi}.so.1"
    with zipfile.ZipFile(download("bun", arch, downloads)) as archive:
        member, = [name for name in archive.namelist() if name.endswith("/bun")]
        files = {"bun": archive.read(member)}
    for part, member, output in [
        ("musl", "lib/" + loader, loader),
        ("libgcc", "usr/lib/libgcc_s.so.1", "libgcc_s.so.1"),
        ("libstdc++", "usr/lib/libstdc++.so.6.0.34", "libstdc++.so.6"),
    ]:
        # An Alpine package is several gzip archives in a row, hence ignore_zeros.
        with tarfile.open(fileobj=download(part, arch, downloads), mode="r:gz", ignore_zeros=True) as archive:
            info = archive.getmember(member)
            if not info.isfile():
                raise Refused(f"{member} is not a regular file")
            files["lib/" + output] = archive.extractfile(info).read()

    provided = {path.split("/")[-1] for path in files if path.startswith("lib/")} | {libc}
    for path, binary in files.items():
        wanted, needed = linkage(binary, machine)
        if path == "bun" and wanted != "/lib/" + loader:
            raise Refused(f"Bun asks for the loader {wanted}")
        if needed - provided:
            raise Refused(f"{path} needs {', '.join(sorted(needed - provided))}, which the image doesn't have")
        print(f"{arch} {path}: needs {', '.join(sorted(needed)) or 'nothing'}")
    return files, {f"lib/{libc}": loader}


# Each server is one file, beside the ones that it starts by themselves.
SHARED = ("worker.js", "sparql-process.js", "oxigraph.wasm")
SERVERS = {"demo": ("demo.js", *SHARED), "host": ("host.js", *SHARED, "sqlite.js")}


def application():
    """Return the built app and the notices, grouped by the folder the Dockerfile copies."""
    dist = REPO / "dist"
    web = sorted(path for path in (dist / "web").rglob("*") if not path.is_dir())
    wanted = {
        **{f"common/app/web/{path.relative_to(dist / 'web').as_posix()}": path for path in web},
        "common/app/health.js": HERE / "health.js",
        "common/" + LICENCES + "LICENSE": REPO / "LICENSE",
        "common/" + LICENCES + "THIRD_PARTY_NOTICES.md": REPO / "THIRD_PARTY_NOTICES.md",
        "common/" + LICENCES + "SOURCES.md": HERE / "README.md",
        **{f"{target}/{name}": dist / "server" / name for target, names in SERVERS.items() for name in names},
    }
    if not web:
        raise Refused("dist/web is missing. Run bun run build")
    for path in wanted.values():
        if path.is_symlink() or not path.is_file():
            hint = ". Run bun run build" if dist in path.parents else ""
            raise Refused(f"{path} is missing or not a regular file{hint}")
    return {name: path.read_bytes() for name, path in wanted.items()}


def stage(files, links, output):
    """Replace `output` with exactly these files. A failure leaves the old folder as it was."""
    if output.is_symlink() or output.parent.is_symlink():
        raise Refused(f"{output} is a link")
    output.parent.mkdir(parents=True, exist_ok=True)
    fresh = Path(tempfile.mkdtemp(prefix=output.name + "-", dir=output.parent))
    try:
        for name, data in files.items():
            path = fresh / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
            program = name.endswith("/bun") or "/lib/" in name
            path.chmod(0o555 if program else 0o444)
        for name, target in links.items():
            (fresh / name).symlink_to(target)
        # The image keeps these modes, and its user is not the one who runs this script.
        for folder, _, _ in os.walk(fresh):
            os.chmod(folder, 0o755)
        if output.exists():
            shutil.rmtree(output)
        fresh.rename(output)
    except BaseException:
        shutil.rmtree(fresh, ignore_errors=True)
        raise


def main():
    machine = platform.machine().lower()
    native = {"aarch64": "arm64", "x86_64": "amd64"}.get(machine, machine)
    parser = argparse.ArgumentParser(description="Collect the files of the container image in .local/oci.")
    parser.add_argument("--arch", choices=MACHINES, default=native, help="architecture of the image (default: this computer's)")
    parser.add_argument("--downloads", type=Path, default=REPO / ".local/downloads", help="folder that keeps the pinned files")
    parser.add_argument("--check", action="store_true", help="check the pinned files, and collect nothing")
    args = parser.parse_args()
    binaries, links = runtime(args.arch, args.downloads)
    if args.check:
        return
    system = f"linux-{args.arch}/"
    files = {**{system + name: data for name, data in binaries.items()}, **application()}
    output = REPO / ".local/oci"
    stage(files, {system + name: target for name, target in links.items()}, output)
    for name in sorted(files):
        print(f"{len(files[name]):>10}  {name}")
    print(f"Ready in {output.relative_to(REPO)}")


if __name__ == "__main__":
    try:
        main()
    except Refused as problem:
        sys.exit(str(problem))
