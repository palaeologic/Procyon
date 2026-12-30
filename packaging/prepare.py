"""Stage only the approved ELF runtime files and notices. No image operations."""

import argparse
from hashlib import sha256
from io import BytesIO
from pathlib import Path
import platform
import struct
import subprocess
import tarfile
import zipfile


HERE = Path(__file__).resolve().parent
REPO = HERE.parent
OUTPUT = REPO / ".local/oci"
BUN = "https://github.com/oven-sh/bun/releases/download/bun-v1.5.0/"
ALPINE = "https://dl-cdn.alpinelinux.org/alpine/v3.23/main/"
ARCHES = {
    # Linux ABI, Bun archive architecture, ELF machine, SHA-256 of archive payloads.
    "arm64": ("aarch64", "aarch64", 183, {
        "bun": "b5f0ded586b0df8b01e6ed6747c7e34fe3deed2f3e2a5600c5c43172b2af2d43",
        "musl": "201a82c6ed67d63f2f266a58508ad1f6735da2019f1b63fdd2e5fc26483ec030",
        "libgcc": "eaaafda78fde1c904e1741680ddea91649f051e29a343152c8a4327605704b0f",
        "libstdc++": "10d72e25f6fcc0f3d9fdd801c9bdaed81d6e836aa2b65b63f25d2d97f860a7d1",
    }),
    "amd64": ("x86_64", "x64", 62, {
        "bun": "f8fbc2b0bdb495733e70306a627e4ea86d82ae6d4193b7f0a1c941a7c33f7d71",
        "musl": "adfba4e6a8026180c4acbdb154eb1b03b85249e8daf65737d4678bb5cacb0a00",
        "libgcc": "4279d14cbf43311312d3a7d43619f4c15ede2e46d5608ba421ed157ded57c700",
        "libstdc++": "d4be2967a06d78b499f5e136323f4ebe51ad367b381933b3369539499c4f5752",
    }),
}


def download(url, expected, local=None):
    if local is None:
        raw = subprocess.check_output([
            "curl", "--disable", "--fail", "--silent", "--show-error", "--location",
            "--proto", "=https", "--proto-redir", "=https", "--max-time", "180", url,
        ])
    else:
        raw = local.read_bytes()
    if sha256(raw).hexdigest() != expected:
        raise ValueError("Unexpected archive digest")
    return BytesIO(raw)


def linkage(binary, machine):
    """Read ELF64 dynamic dependencies without executing target architecture code."""
    def read(fmt, offset):
        return struct.unpack_from("<" + fmt, binary, offset)

    if binary[:6] != b"\x7fELF\x02\x01" or read("H", 18)[0] != machine:
        raise ValueError("Wrong binary format or target architecture")
    phoff, = read("Q", 32)
    width, count = read("HH", 54)
    headers = [read("IIQQQQQQ", phoff + width * i) for i in range(count)]
    interpreter, needed = None, set()
    for kind, _, offset, _, _, size, _, _ in headers:
        if kind == 3:  # PT_INTERP
            interpreter = binary[offset:offset + size - 1].decode("ascii")
        if kind == 2:  # PT_DYNAMIC
            entries = [read("QQ", i) for i in range(offset, offset + size, 16)]
            address = dict(entries)[5]  # DT_STRTAB
            base = next(start + address - va for tag, _, start, va, _, length, _, _ in headers
                        if tag == 1 and va <= address < va + length)
            for tag, value in entries:
                if tag == 1:  # DT_NEEDED
                    end = binary.index(b"\0", base + value)
                    needed.add(binary[base + value:end].decode("ascii"))
    return interpreter, needed


def runtime(arch, local_bun=None):
    abi, bun_arch, machine, hashes = ARCHES[arch]
    name = f"bun-linux-{bun_arch}-musl"
    loader = f"ld-musl-{abi}.so.1"
    libc = f"libc.musl-{abi}.so.1"
    with zipfile.ZipFile(download(BUN + name + ".zip", hashes["bun"], local_bun)) as archive:
        files = {"bun": archive.read(name + "/bun")}
    packages = [
        ("musl", "musl-1.2.5-r25", "lib/" + loader, loader),
        ("libgcc", "libgcc-15.2.0-r2", "usr/lib/libgcc_s.so.1", "libgcc_s.so.1"),
        ("libstdc++", "libstdc%2B%2B-15.2.0-r2", "usr/lib/libstdc++.so.6.0.34", "libstdc++.so.6"),
    ]
    for key, package, member, output in packages:
        raw = download(ALPINE + abi + "/" + package + ".apk", hashes[key])
        # APK v2 contains concatenated archives. Read only the pinned regular member.
        with tarfile.open(fileobj=raw, mode="r:gz", ignore_zeros=True) as archive:
            if not archive.getmember(member).isfile():
                raise ValueError("Expected regular ELF file")
            files["lib/" + output] = archive.extractfile(member).read()
    allowed = {libc, "libstdc++.so.6", "libgcc_s.so.1"}
    for path, binary in files.items():
        interp, dependencies = linkage(binary, machine)
        if path == "bun" and interp != "/lib/" + loader:
            raise ValueError("Unexpected ELF interpreter")
        if not dependencies <= allowed:
            raise ValueError("Unreviewed dynamic dependency")
        print(arch, path, sorted(dependencies))
    return files, libc, loader


def notice_files():
    output = {"THIRD_PARTY_NOTICES.md": REPO / "THIRD_PARTY_NOTICES.md",
              "runtime.md": HERE / "README.md"}
    for name, folder in [("runtime", HERE / "licenses"), ("notices", REPO / "notices")]:
        if not folder.is_dir() or folder.is_symlink():
            raise ValueError("Missing or linked licence directory")
        for path in folder.rglob("*"):
            if path.is_symlink():
                raise ValueError("Linked notice")
            if path.is_file():
                output[name + "/" + path.relative_to(folder).as_posix()] = path
    if any(p.is_symlink() for p in output.values()):
        raise ValueError("Linked notice")
    return {"usr/share/licenses/" + name: p.read_bytes() for name, p in output.items()}


def stage(files, libc, loader):
    if OUTPUT.parent.is_symlink() or OUTPUT.is_symlink():
        raise ValueError("Refusing linked staging directory")
    link = OUTPUT / "lib" / libc
    if OUTPUT.exists():
        # Repeated preparation is read-only. Prevent unknown files entering a build.
        expected = {OUTPUT / key for key in files} | {link}
        actual = {p for p in OUTPUT.rglob("*") if p.is_symlink() or not p.is_dir()}
        if (expected != actual or not link.is_symlink() or link.readlink() != Path(loader)
                or any((OUTPUT / k).is_symlink() or (OUTPUT / k).read_bytes() != v
                       for k, v in files.items())):
            raise ValueError("Use a fresh staging directory. Existing files differ.")
        return
    OUTPUT.mkdir(parents=True)
    for name, data in files.items():
        path = OUTPUT / name
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("xb") as handle:
            handle.write(data)
        path.chmod(0o555 if name == "bun" or name.startswith("lib/") else 0o444)
    link.symlink_to(loader)


def main():
    native = {"aarch64": "arm64", "x86_64": "amd64"}.get(platform.machine(), platform.machine())
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--arch", choices=ARCHES, default=native)
    parser.add_argument("--bun-zip", type=Path, help="Local copy of the exact official archive")
    parser.add_argument("--check", action="store_true", help="Check binary closure without staging")
    args = parser.parse_args()
    files, libc, loader = runtime(args.arch, args.bun_zip)
    if not args.check:
        stage(files | notice_files(), libc, loader)
        print("Prepared local runtime context for", args.arch)


if __name__ == "__main__":
    main()
