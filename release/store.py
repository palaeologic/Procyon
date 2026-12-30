"""The release directory: files named by their SHA-256, and one pointer replaced atomically."""

from collections.abc import Iterable, Iterator
from contextlib import contextmanager
from dataclasses import asdict, dataclass, field
import fcntl
from hashlib import sha256
import json
import os
from pathlib import Path
from typing import Any

from .config import DIGEST
from .content import canonical
from .errors import ReleaseError
from .terms import IDENTIFIER

SUFFIXES = {"manifests": ".json", "graphs": ".json", "rdf": ".nq"}
TEMPORARY = ".part"


@dataclass
class Active:
    """What active.json says."""

    current: str
    previous: list[str] = field(default_factory=list)
    late: list[str] = field(default_factory=list)
    quarantined: list[str] = field(default_factory=list)
    v: int = 1

    def is_valid(self) -> bool:
        lists = (self.previous, self.late, self.quarantined)
        return (type(self.v) is int and self.v == 1 and isinstance(self.current, str)
                and all(isinstance(names, list) and all(isinstance(name, str) for name in names)
                        for names in lists)
                and all(DIGEST.fullmatch(name) for name in [self.current, *self.previous])
                and len(self.previous) <= 2
                and all(IDENTIFIER.fullmatch(name) for name in [*self.late, *self.quarantined]))


def measure(_: str, chunks: Iterable[bytes]) -> str:
    """Stands in for `Store.put` when nothing should be written."""
    digest = sha256()
    for chunk in chunks:
        digest.update(chunk)
    return digest.hexdigest()


class Store:
    def __init__(self, root: Path) -> None:
        self.root = root

    @contextmanager
    def writing(self) -> Iterator[None]:
        """Held while files are written or deleted. Readers need no lock."""
        self.root.mkdir(parents=True, exist_ok=True)
        for folder in SUFFIXES:
            (self.root / folder).mkdir(exist_ok=True)
        with self._lock(".writing.lock"):
            yield

    @contextmanager
    def switching(self) -> Iterator[Active]:
        """Held only while active.json is read and replaced, so that nobody waits for a build.

        Whoever needs both locks takes `writing` first.
        """
        if not self.root.is_dir():
            raise ReleaseError("active.json: nothing has been published here")
        with self._lock(".switching.lock"):
            yield self.live()

    @contextmanager
    def _lock(self, name: str) -> Iterator[None]:
        with (self.root / name).open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            yield

    def active(self) -> Active | None:
        try:
            data = (self.root / "active.json").read_bytes()
        except FileNotFoundError:
            return None
        try:
            active = Active(**json.loads(data))
            if active.is_valid() and canonical(asdict(active)) == data:
                return active
        except (TypeError, ValueError):
            pass
        raise ReleaseError("active.json: not valid")

    def live(self) -> Active:
        active = self.active()
        if active is None:
            raise ReleaseError("active.json: nothing has been published here")
        return active

    def path(self, folder: str, name: str) -> Path:
        return self.root / folder / (name + SUFFIXES[folder])

    def read(self, folder: str, name: str) -> bytes:
        """The bytes of one file, checked against its name."""
        path = self.path(folder, name)
        try:
            data = path.read_bytes()
        except OSError:
            raise ReleaseError(f"{folder}/{path.name}: cannot be read") from None
        if sha256(data).hexdigest() != name:
            raise ReleaseError(f"{folder}/{path.name}: SHA-256 differs from its name")
        return data

    def check(self, folder: str, name: str) -> None:
        """Compare one file with its name, without holding it in memory."""
        path = self.path(folder, name)
        digest = sha256()
        try:
            with path.open("rb") as file:
                while chunk := file.read(1 << 20):
                    digest.update(chunk)
        except OSError:
            raise ReleaseError(f"{folder}/{path.name}: cannot be read") from None
        if digest.hexdigest() != name:
            raise ReleaseError(f"{folder}/{path.name}: SHA-256 differs from its name")

    def manifest(self, name: str) -> dict[str, Any]:
        return json.loads(self.read("manifests", name))

    def put(self, folder: str, chunks: Iterable[bytes]) -> str:
        """Write a file under the SHA-256 of its bytes and return that name."""
        temporary = self.root / folder / TEMPORARY
        digest = sha256()
        with temporary.open("wb") as file:
            for chunk in chunks:
                digest.update(chunk)
                file.write(chunk)
            _sync(file)
        name = digest.hexdigest()
        os.replace(temporary, self.path(folder, name))
        _sync_folder(self.root / folder)
        return name

    def activate(self, active: Active) -> None:
        """Everything `active` names must be on disk already."""
        temporary = self.root / f"active{TEMPORARY}"
        with temporary.open("wb") as file:
            file.write(canonical(asdict(active)))
            _sync(file)
        os.replace(temporary, self.root / "active.json")
        _sync_folder(self.root)

    def clean(self) -> None:
        """Delete the files that no retained manifest uses, and nothing Release didn't write."""
        active = self.active()
        kept: dict[str, set[str]] = {folder: set() for folder in SUFFIXES}
        if active:
            kept["manifests"] = {active.current, *active.previous}
            for name in kept["manifests"]:
                for entry in entries(self.manifest(name)):
                    kept["graphs"].add(entry["sha256"])
                    kept["rdf"].add(entry["rdf"])
        for folder, suffix in SUFFIXES.items():
            for path in (self.root / folder).iterdir():
                ours = path.suffix == suffix and DIGEST.fullmatch(path.stem)
                if path.name == TEMPORARY or (ours and path.stem not in kept[folder]):
                    path.unlink()


def entries(manifest: dict[str, Any]) -> Iterator[dict[str, Any]]:
    """Every graph version a manifest names, the replaced ones included."""
    for entry in manifest["graphs"]:
        yield entry
        if "before" in entry:
            yield entry["before"]


def _sync(file: Any) -> None:
    file.flush()
    os.fsync(file.fileno())


def _sync_folder(folder: Path) -> None:
    descriptor = os.open(folder, os.O_RDONLY)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)
