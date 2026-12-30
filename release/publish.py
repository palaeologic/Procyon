"""Atomic POSIX release rotation. The publisher alone owns its output directory."""

from contextlib import contextmanager
import fcntl
from hashlib import sha256
import json
import os
from pathlib import Path
import tempfile

from .builder import build
from .reasoner import canonical, digest, require

SLOTS = ("current", "previous", "older")
OUTPUT = Path(".local/releases")


@contextmanager
def locked(output):
    output.parent.mkdir(exist_ok=True, parents=True)
    with (output.parent / f".{output.name}.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield


def verified(paths, slot):
    data = paths / f"{slot}.json"
    if not data.exists():
        return None
    raw = data.read_bytes()
    bundle = json.loads(raw)
    rdf = (paths / f"{slot}.nq").read_bytes()
    require(bundle["validation"] == "passed" and bundle["v"] == 1)
    require(sha256(rdf).hexdigest() == bundle["rdfChecksum"])
    for g in bundle["graphs"]:
        require(g["state"] == "released")
        require(g["checksum"] == digest({k: g[k] for k in ("items", "facts")}))
    return raw, rdf


def _active(output):
    if not output.is_symlink():
        require(not output.exists())
        return None
    link = Path(os.readlink(output))
    require(len(link.parts) == 1 and link.name.startswith(f".{output.name}-"))
    active = output.parent / link
    require(active.is_dir() and not active.is_symlink())
    require((active / "publisher").read_text() == active.name)
    return active


def _retire(directory):
    # The publisher replaces its fixed, known outputs only. Never recurse
    # through a path provided by a release manifest or the CLI.
    for slot in SLOTS:
        for ext in ("json", "nq"):
            (directory / f"{slot}.{ext}").unlink(missing_ok=True)
    for name in ("failed.json", "publisher"):
        (directory / name).unlink(missing_ok=True)
    directory.rmdir()


def _swap(output, active, slots, failures):
    stage = Path(tempfile.mkdtemp(dir=output.parent, prefix=f".{output.name}-"))
    # Keep a unique link name alongside the uniquely created stage.
    next_link = stage.parent / (stage.name + ".next")
    try:
        (stage / "publisher").write_text(stage.name)
        for slot, version in zip(SLOTS, slots):
            if version is not None:
                raw, rdf = version
                (stage / f"{slot}.json").write_bytes(raw)
                (stage / f"{slot}.nq").write_bytes(rdf)
                require(verified(stage, slot) == version)
        (stage / "failed.json").write_bytes(canonical(failures))
        next_link.symlink_to(stage.name, target_is_directory=True)
        try:
            os.replace(next_link, output)
        finally:
            next_link.unlink(missing_ok=True)
    except Exception:
        if not output.is_symlink() or os.readlink(output) != stage.name:
            _retire(stage)
        raise
    if active:
        _retire(active)


def publish(output=OUTPUT, *, previous=False, rollback=False, failed=None, prohibited=()):
    """Advance the whole immutable view, including history, with one pointer change."""
    with locked(output):
        active = _active(output)
        current, prior, older = [verified(active, s) if active else None for s in SLOTS]
        if failed:
            require(current is not None)
            graphs = json.loads(current[0])["graphs"]
            require(failed in {g["id"] for g in graphs})
            affected = set(json.loads((active / "failed.json").read_bytes()))
            affected.add(failed)
            for _ in range(len(graphs)):
                affected.update(g["id"] for g in graphs if affected.intersection(g["requires"]))
            _swap(output, active, [current, prior, older], sorted(affected))
            return
        if rollback:
            require(prior is not None)
            # Only a previously validated, still approved pair may be restored.
            require(prior == build(False, prohibited) or prior == build(True, prohibited))
            _swap(output, active, [prior, current, older], [])
            return
        candidate = build(previous, prohibited)
        slots = [candidate, current, prior] if current != candidate else [current, prior, older]
        _swap(output, active, slots, [])
