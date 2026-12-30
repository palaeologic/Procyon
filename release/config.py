"""Read and check the JSON file that describes a release. Anything unexpected is refused."""

from collections.abc import Callable
from dataclasses import dataclass, replace
from datetime import datetime
import json
from pathlib import Path
import re
from typing import Any

import pyoxigraph

from .errors import ReleaseError
from .terms import IDENTIFIER, RESERVED, SWITCHES

FORMATS = {
    ".ttl": pyoxigraph.RdfFormat.TURTLE,
    ".trig": pyoxigraph.RdfFormat.TRIG,
    ".nt": pyoxigraph.RdfFormat.N_TRIPLES,
    ".nq": pyoxigraph.RdfFormat.N_QUADS,
}
DATASETS = {".trig", ".nq"}
VERSION = re.compile(r"[A-Za-z0-9._-]{1,64}")
PREFIX = re.compile(r"[A-Za-z0-9_-]{0,32}")
DIGEST = re.compile(r"[0-9a-f]{64}")
TIME = re.compile(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ")


@dataclass(frozen=True)
class SourceFile:
    name: str
    path: Path
    sha256: str | None
    graph: str | None


@dataclass(frozen=True)
class GraphConfig:
    id: str
    iri: str
    role: str
    origin: str
    audience: str
    version: str
    source_at: str
    files: tuple[SourceFile, ...] = ()
    # Ontologies only: a file with people's own rules.
    own_rules: Path | None = None
    # Record graphs only.
    ontology: str = ""
    conclusions: "GraphConfig | None" = None


@dataclass(frozen=True)
class Config:
    release: str
    mapping: str
    namespaces: dict[str, str]
    policy: Path
    shapes: Path
    rules: tuple[str, ...]
    fresh_days: int
    ontologies: tuple[GraphConfig, ...]
    records: tuple[GraphConfig, ...]


def is_time(value: str) -> bool:
    if not TIME.fullmatch(value):
        return False
    try:
        datetime.strptime(value, "%Y-%m-%dT%H:%M:%SZ")
    except ValueError:
        return False
    return True


def is_iri(value: str) -> bool:
    try:
        pyoxigraph.NamedNode(value)
    except ValueError:
        return False
    return ":" in value


def is_origin(value: str) -> bool:
    return 0 < len(value) <= 120 and value.isprintable() and value == value.strip()


def read_bytes(path: Path) -> bytes:
    try:
        return path.read_bytes()
    except OSError:
        raise ReleaseError(f"{path.name}: cannot be read") from None


def read_text(path: Path) -> str:
    try:
        return read_bytes(path).decode()
    except UnicodeDecodeError:
        raise ReleaseError(f"{path.name}: not UTF-8 text") from None


def read_json(path: Path) -> Any:
    def unique(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
        found = dict(pairs)
        if len(found) != len(pairs):
            raise ReleaseError(f"{path.name}: a field is given twice")
        return found

    try:
        return json.loads(read_bytes(path), object_pairs_hook=unique)
    except (ValueError, RecursionError):
        raise ReleaseError(f"{path.name}: not valid JSON") from None


class Fields:
    """One JSON object whose every field must be read, and be what the reader asked for."""

    def __init__(self, where: str, value: Any) -> None:
        self.where = where
        if not isinstance(value, dict):
            raise ReleaseError(f"{where}: must be an object")
        self._left = dict(value)

    def __enter__(self) -> "Fields":
        return self

    def __exit__(self, kind: type | None, *_: object) -> None:
        if kind is None and self._left:
            raise ReleaseError(f"{self.where}: unknown field ({len(self._left)})")

    def has(self, name: str) -> bool:
        return name in self._left

    def take(self, name: str, kind: type) -> Any:
        if name not in self._left:
            raise ReleaseError(f"{self.where}: {name} is missing")
        value = self._left.pop(name)
        # bool is a kind of int in Python, but true is not a number here.
        if type(value) is not kind:
            raise ReleaseError(f"{self.where}: {name} has the wrong type")
        return value

    def text(self, name: str, check: Callable[[str], object]) -> str:
        value = self.take(name, str)
        if not check(value):
            raise ReleaseError(f"{self.where}: {name} is not allowed")
        return value

    def version_one(self) -> None:
        if self.take("v", int) != 1:
            raise ReleaseError(f"{self.where}: v must be 1")


def load(path: Path) -> Config:
    with Fields(path.name, read_json(path)) as top:
        top.version_one()
        release = top.text("release", VERSION.fullmatch)
        mapping = top.text("mapping", VERSION.fullmatch)
        namespaces = top.take("namespaces", dict)
        if not all(is_iri(iri) and not iri.startswith(RESERVED) and isinstance(prefix, str)
                   and PREFIX.fullmatch(prefix) for iri, prefix in namespaces.items()):
            raise ReleaseError(f"{path.name}: namespaces is not allowed")
        policy = path.parent / top.text("policy", bool)
        shapes = path.parent / top.text("shapes", bool)
        switches = top.take("rules", list)
        if (not all(isinstance(name, str) and name in SWITCHES for name in switches)
                or len(set(switches)) != len(switches)):
            raise ReleaseError(f"{path.name}: rules is not allowed")
        fresh_days = top.take("freshDays", int)
        if not 1 <= fresh_days <= 3660:
            raise ReleaseError(f"{path.name}: freshDays is not allowed")
        graphs = [_graph(f"{path.name}: graphs[{i}]", value, path.parent)
                  for i, value in enumerate(top.take("graphs", list))]
    ontologies = tuple(graph for graph in graphs if graph.role == "ontology")
    records = _join(path.name, graphs, {graph.id: graph for graph in ontologies})
    return Config(release, mapping, namespaces, policy, shapes,
                  tuple(rule for name, rules in SWITCHES.items() if name in switches
                        for rule in rules), fresh_days, ontologies, records)


def _graph(where: str, value: Any, folder: Path) -> GraphConfig:
    with Fields(where, value) as fields:
        key = fields.text("id", IDENTIFIER.fullmatch)
        role = fields.text("role", ("ontology", "records").__contains__)
        version = fields.text("version", VERSION.fullmatch)
        audience = fields.text("audience", IDENTIFIER.fullmatch)
        source_at = fields.text("sourceAt", is_time)
        files = tuple(_file(f"{where}.files[{i}]", file, folder)
                      for i, file in enumerate(fields.take("files", list)))
        if not files:
            raise ReleaseError(f"{where}: files is empty")
        origin = fields.text("origin", is_origin)
        iri = _graph_iri(fields) or default_iri(key, version)
        ontology, conclusions, own_rules = "", None, None
        if role == "ontology" and fields.has("ownRules"):
            own_rules = folder / fields.text("ownRules", bool)
        if role == "records":
            ontology = fields.text("ontology", IDENTIFIER.fullmatch)
            if fields.has("conclusions"):
                with Fields(f"{where}.conclusions", fields.take("conclusions", dict)) as inner:
                    # The version needs the ontology's, which may not have been read yet.
                    conclusions = GraphConfig(
                        id=inner.text("id", IDENTIFIER.fullmatch), iri=_graph_iri(inner),
                        role="conclusions", origin=inner.text("origin", is_origin),
                        audience=audience, version="", source_at=source_at)
    return GraphConfig(key, iri, role, origin, audience, version, source_at, files, own_rules,
                       ontology, conclusions)


def _graph_iri(fields: Fields) -> str:
    if not fields.has("iri"):
        return ""
    return fields.text("iri", lambda iri: is_iri(iri) and not iri.startswith(RESERVED))


def default_iri(key: str, version: str) -> str:
    return f"{RESERVED}graph:{key}:{version}"


def _file(where: str, value: Any, folder: Path) -> SourceFile:
    with Fields(where, value) as fields:
        name = fields.text("path", bool)
        suffix = Path(name).suffix.lower()
        if suffix not in FORMATS:
            raise ReleaseError(f"{where}: unsupported format")
        digest = fields.text("sha256", DIGEST.fullmatch) if fields.has("sha256") else None
        graph = None
        if fields.has("graph"):
            graph = fields.text("graph", is_iri)
            if suffix not in DATASETS:
                raise ReleaseError(f"{where}: graph needs TriG or N-Quads")
    return SourceFile(Path(name).name, folder / name, digest, graph)


def _join(name: str, graphs: list[GraphConfig],
          ontologies: dict[str, GraphConfig]) -> tuple[GraphConfig, ...]:
    """Connect record graphs to their ontologies, and give conclusions a version."""
    records = []
    for graph in graphs:
        if graph.role != "records":
            continue
        if graph.ontology not in ontologies:
            raise ReleaseError(f"{name}: ontology of a record graph is not in this release")
        inferred = graph.conclusions
        if inferred:
            # Conclusions change with either source, so their version names both.
            version = f"{graph.version}+{ontologies[graph.ontology].version}"
            inferred = replace(inferred, version=version,
                               iri=inferred.iri or default_iri(inferred.id, version))
        records.append(replace(graph, conclusions=inferred))
    every = [*ontologies.values(), *records, *(g.conclusions for g in records if g.conclusions)]
    if (len({graph.id for graph in every}) != len(every)
            or len({graph.iri for graph in every}) != len(every)
            or len(ontologies) + len(records) != len(graphs)):
        raise ReleaseError(f"{name}: two graphs share an id or iri")
    return tuple(records)
