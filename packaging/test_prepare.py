"""Tests for prepare.py. Run with: python packaging/test_prepare.py"""

import contextlib
import io
import os
from pathlib import Path
import struct
import tempfile
import unittest
from unittest import mock

import prepare


def elf(machine=183, loader=b"/lib/ld-musl-aarch64.so.1", needed=(b"libc.musl-aarch64.so.1",)):
    """The smallest ELF file with a loader and dynamic dependencies."""
    names = b"\0" + b"".join(name + b"\0" for name in needed)
    base, shift = 64 + 3 * 56, 0x10000  # Addresses differ from offsets, as in real files.
    texts = loader + b"\0" + names
    table = base + len(texts)
    entries = [(1, names.index(name)) for name in needed] + [(5, shift + base + len(loader) + 1), (0, 0)]
    dynamic = b"".join(struct.pack("<QQ", *entry) for entry in entries)
    header = b"\x7fELF\x02\x01" + bytes(12) + struct.pack("<H", machine) + bytes(12) + struct.pack("<Q", 64)
    header = header.ljust(54, b"\0") + struct.pack("<HH", 56, 3)
    size = table + len(dynamic)
    programs = b"".join(struct.pack("<IIQQQQQQ", *row) for row in [
        (3, 4, base, shift + base, 0, len(loader) + 1, len(loader) + 1, 1),
        (1, 4, 0, shift, 0, size, size, 1),
        (2, 4, table, shift + table, 0, len(dynamic), len(dynamic), 8),
    ])
    return header.ljust(64, b"\0") + programs + texts + dynamic


class Prepare(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)

    def test_linkage_reads_loader_and_dependencies(self):
        self.assertEqual(prepare.linkage(elf(needed=(b"liba.so", b"libb.so")), 183),
                         ("/lib/ld-musl-aarch64.so.1", {"liba.so", "libb.so"}))

    def test_linkage_refuses_another_architecture_or_format(self):
        for binary in (elf(machine=62), b"#!/bin/sh\n" + bytes(100)):
            with self.assertRaises(prepare.Refused):
                prepare.linkage(binary, 183)

    def test_an_unexpected_file_is_refused_and_not_downloaded_again(self):
        (self.root / "arm64-bun-linux-aarch64-musl.zip").write_bytes(b"something else")
        with mock.patch.object(prepare.subprocess, "run") as run, self.assertRaisesRegex(prepare.Refused, "SHA-256"):
            prepare.download("bun", "arm64", self.root)
        run.assert_not_called()

    def test_a_download_with_the_wrong_content_is_not_kept(self):
        answer = mock.Mock(returncode=0, stdout=b"something else")
        with mock.patch.object(prepare.subprocess, "run", return_value=answer), self.assertRaises(prepare.Refused):
            prepare.download("musl", "amd64", self.root / "kept")
        self.assertFalse((self.root / "kept").exists())

    def test_a_library_the_image_lacks_is_refused(self):
        files = {"bun": elf(needed=(b"libssl.so.3",)), "lib/ld-musl-aarch64.so.1": elf(needed=())}
        with self.fake_archives(files), self.assertRaisesRegex(prepare.Refused, "libssl.so.3"):
            prepare.runtime("arm64", self.root)

    def test_the_runtime_is_bun_and_three_libraries(self):
        with self.fake_archives({"bun": elf()}):
            files, links = prepare.runtime("arm64", self.root)
        self.assertEqual(sorted(files), ["bun", "lib/ld-musl-aarch64.so.1", "lib/libgcc_s.so.1", "lib/libstdc++.so.6"])
        self.assertEqual(links, {"lib/libc.musl-aarch64.so.1": "ld-musl-aarch64.so.1"})

    @contextlib.contextmanager
    def fake_archives(self, files):
        def download(part, arch, downloads):
            data = io.BytesIO()
            if part == "bun":
                with prepare.zipfile.ZipFile(data, "w") as archive:
                    archive.writestr("bun-linux-aarch64-musl/bun", files["bun"])
            else:
                member = {"musl": "lib/ld-musl-aarch64.so.1", "libgcc": "usr/lib/libgcc_s.so.1",
                          "libstdc++": "usr/lib/libstdc++.so.6.0.34"}[part]
                with prepare.tarfile.open(fileobj=data, mode="w:gz") as archive:
                    info = prepare.tarfile.TarInfo(member)
                    info.size = len(elf(needed=()))
                    archive.addfile(info, io.BytesIO(elf(needed=())))
            data.seek(0)
            return data
        with mock.patch.object(prepare, "download", download), contextlib.redirect_stdout(io.StringIO()):
            yield

    def repository(self):
        for name in ("dist/web/index.html", "dist/web/app.js", "dist/server/host.js", "dist/server/demo.js",
                     "dist/server/worker.js", "dist/server/sparql-process.js", "dist/server/oxigraph.wasm",
                     "dist/server/sqlite.js",
                     "LICENSE", "THIRD_PARTY_NOTICES.md"):
            path = self.root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(name)
        return mock.patch.object(prepare, "REPO", self.root)

    def test_each_target_gets_only_its_own_server(self):
        with self.repository():
            names = prepare.application()
        self.assertEqual({name for name in names if name.startswith(("demo/", "host/"))},
                         {"host/sqlite.js", *(f"{target}/{name}" for target in ("demo", "host")
                          for name in (f"{target}.js", "worker.js", "sparql-process.js", "oxigraph.wasm"))})
        self.assertIn("common/app/web/index.html", names)
        self.assertIn("common/usr/share/licenses/procyon/THIRD_PARTY_NOTICES.md", names)

    def test_a_missing_build_or_notice_is_refused(self):
        for name in ("dist/server/worker.js", "dist/server/oxigraph.wasm", "THIRD_PARTY_NOTICES.md"):
            with self.subTest(name), self.repository():
                (self.root / name).unlink()
                with self.assertRaisesRegex(prepare.Refused, name):
                    prepare.application()

    def test_the_image_user_can_read_everything_whatever_the_umask(self):
        output = self.root / "oci"
        before = os.umask(0o077)
        try:
            prepare.stage({"linux-arm64/bun": b"program", "common/app/index.html": b"page"},
                          {"linux-arm64/link": "bun"}, output)
        finally:
            os.umask(before)
        modes = {path.relative_to(output).as_posix(): path.stat().st_mode & 0o777
                 for path in [output, *output.rglob("*")]}
        self.assertEqual(modes, {".": 0o755, "linux-arm64": 0o755, "linux-arm64/bun": 0o555, "linux-arm64/link": 0o555,
                                 "common": 0o755, "common/app": 0o755, "common/app/index.html": 0o444})

    def test_staging_again_leaves_no_old_file(self):
        output = self.root / "oci"
        prepare.stage({"old": b"1"}, {}, output)
        prepare.stage({"new": b"2"}, {}, output)
        self.assertEqual([path.name for path in output.iterdir()], ["new"])
        self.assertEqual([path.name for path in self.root.iterdir()], ["oci"])

    def test_a_failure_keeps_the_last_good_folder(self):
        output = self.root / "oci"
        prepare.stage({"old": b"1"}, {}, output)
        with self.assertRaises(TypeError):
            prepare.stage({"new": b"2", "broken": None}, {}, output)
        self.assertEqual([path.name for path in output.iterdir()], ["old"])

    def test_a_linked_folder_is_refused(self):
        (self.root / "elsewhere").mkdir()
        (self.root / "oci").symlink_to("elsewhere")
        with self.assertRaises(prepare.Refused):
            prepare.stage({"new": b"2"}, {}, self.root / "oci")


if __name__ == "__main__":
    unittest.main()
