"""The commands that change what is live. Each one ends by replacing active.json once."""

from collections.abc import Iterable
from dataclasses import dataclass, replace
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .build import Build, Put
from .config import is_time, load
from .content import canonical
from .errors import ReleaseError
from .store import Active, Store, entries, measure

Manifest = dict[str, Any]


@dataclass
class Report:
    """What a build produced, for a summary without any data."""

    name: str
    manifest: Manifest
    # The live manifest this build was compared with, and its name.
    live: Manifest | None
    replaces: str | None
    left_out: dict[str, int]
    # What the OWL statements among those would have said, by kind.
    unused: dict[str, dict[str, int]]

    @property
    def is_live_already(self) -> bool:
        return self.name == self.replaces


def check(config: Path, store: Store, at: str | None = None) -> Report:
    """Do everything `publish` does, but write nothing."""
    return _build(config, store, at, measure)


def publish(config: Path, store: Store, at: str | None = None, renew: bool = False) -> Report:
    """With `renew`, changed graphs get new versions by themselves. The others stay as they are."""
    with store.writing():
        report = _build(config, store, at, store.put, renew)
        if report.live is None:
            store.activate(Active(report.name))
        else:
            _replace_live(store, report, report.live)
        store.clean()
        return report


def _replace_live(store: Store, report: Report, live: Manifest) -> None:
    # Marks may have changed during the build, so active.json is read again.
    with store.switching() as active:
        if active.current != report.replaces:
            raise ReleaseError("active.json: another release went live during this build")
        if active.current == report.name:
            return
        manifest = report.manifest
        earlier = [name for name in [active.current, *active.previous] if name != report.name][:2]
        store.activate(Active(
            report.name, earlier, _still_late(active, manifest, live),
            _with_dependents(active.quarantined, [manifest, *map(store.manifest, earlier)])))


def rollback(store: Store) -> None:
    """Return to the previous release. The one left behind is no longer an earlier release."""
    with store.switching() as active:
        if not active.previous:
            raise ReleaseError("active.json: there is no earlier release")
        name, *earlier = active.previous
        manifest = store.manifest(name)
        for entry in entries(manifest):
            store.check("graphs", entry["sha256"])
            store.check("rdf", entry["rdf"])
        # A late graph is no less late for having gone back to an older version. The files of
        # the release left behind stay until the next publish, as a server may be reading them.
        released = {entry["id"] for entry in manifest["graphs"]}
        store.activate(replace(
            active, current=name, previous=earlier,
            late=_with_dependents(released.intersection(active.late), [manifest])))


def forget(store: Store) -> None:
    """Keep only the live version of every graph, and delete all earlier ones."""
    with store.writing():
        with store.switching() as active:
            manifest = store.manifest(active.current)
            manifest["graphs"] = [
                {name: value for name, value in entry.items() if name != "before"}
                for entry in manifest["graphs"]]
            name = store.put("manifests", [canonical(manifest)])
            store.activate(replace(active, current=name, previous=[]))
        store.clean()


def mark_late(store: Store, graph: str, clear: bool = False) -> None:
    with store.switching() as active:
        manifests = [store.manifest(active.current)]
        store.activate(replace(active, late=_mark(active.late, graph, clear, manifests)))


def quarantine(store: Store, graph: str, lift: bool = False) -> None:
    with store.switching() as active:
        manifests = [store.manifest(name) for name in [active.current, *active.previous]]
        store.activate(replace(
            active, quarantined=_mark(active.quarantined, graph, lift, manifests)))


def _build(config: Path, store: Store, at: str | None, put: Put, renew: bool = False) -> Report:
    if at is None:
        at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    elif not is_time(at):
        raise ReleaseError("--at: must look like 2026-12-30T09:00:00Z")
    active = store.active()
    live = store.manifest(active.current) if active else None
    build = Build(load(config), put, at, live["graphs"] if live else [], renew)
    manifest = build.run()
    name = put("manifests", [canonical(manifest)])
    return Report(name, manifest, live, active.current if active else None, build.left_out,
                  build.unused)


def _mark(marked: list[str], graph: str, clear: bool, manifests: list[Manifest]) -> list[str]:
    if clear:
        if graph not in marked:
            raise ReleaseError("the graph is not marked")
        # What depends on another marked graph as well stays marked.
        marked = [name for name in marked if name not in _with_dependents([graph], manifests)]
        return _with_dependents(marked, manifests)
    if not any(entry["id"] == graph for manifest in manifests for entry in manifest["graphs"]):
        raise ReleaseError("no released graph has this id")
    return _with_dependents([*marked, graph], manifests)


def _with_dependents(marked: Iterable[str], manifests: Iterable[Manifest]) -> list[str]:
    """The marked graphs and, in any of the manifests, everything built from them."""
    found = set(marked)
    graphs = [entry for manifest in manifests for entry in manifest["graphs"]]
    while more := {entry["id"] for entry in graphs if entry["id"] not in found
                   and any(source["id"] in found for source in entry["requires"])}:
        found |= more
    return sorted(found)


def _still_late(active: Active, manifest: Manifest, live: Manifest) -> list[str]:
    """A mark ends when its graph gets another version, not when an unrelated graph does."""
    versions = {entry["id"]: entry["version"] for entry in manifest["graphs"]}
    # A graph whose source is marked too is only late because of that source.
    causes = [entry["id"] for entry in live["graphs"] if entry["id"] in active.late
              and not any(source["id"] in active.late for source in entry["requires"])
              and versions.get(entry["id"]) == entry["version"]]
    return _with_dependents(causes, [manifest])
