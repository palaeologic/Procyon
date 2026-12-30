"""A small release in a temporary directory, and ways to look at what was published."""

from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any
import unittest
from unittest.mock import patch

from release.__main__ import main
from release.publish import publish
from release.store import Store

DEMO = Path(__file__).resolve().parents[2] / "demo"
AT = "2026-12-30T09:00:00Z"
PREFIXES = """
@prefix : <https://example.org/t/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix procyon: <https://w3id.org/procyon/vocab#> .
@prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix sh: <http://www.w3.org/ns/shacl#> .
@prefix skos: <http://www.w3.org/2004/02/skos/core#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
"""
ONTOLOGY = """
:Thing a rdfs:Class ; rdfs:label "Thing" .
:Part a rdfs:Class ; rdfs:label "Part" ; rdfs:subClassOf :Thing .
:touches a rdf:Property ; rdfs:label "Touches" .
:holds a rdf:Property ; rdfs:label "Holds" ; rdfs:subPropertyOf :touches ; rdfs:range :Part .
:size a rdf:Property ; rdfs:label "Size" ; rdfs:range xsd:integer .
"""
RECORDS = """
:a a :Thing ; rdfs:label "Alpha" ; :holds :b ; :size 3 .
:b rdfs:label "Beta" .
"""
SHAPES = """
:Labelled a sh:PropertyShape ; sh:targetSubjectsOf rdfs:label ; sh:path rdfs:label ;
    sh:maxLength 40 .
"""


class ReleaseCase(unittest.TestCase):
    """`self.folder` holds the sources and `self.store` what is published from them."""

    def setUp(self) -> None:
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.folder = Path(temporary.name)
        self.store = Store(self.folder / "releases")
        self.policy: dict[str, Any] = {
            "v": 1, "prohibited": {"predicates": ["https://example.org/t/secret"],
                                   "patterns": [r"FORBIDDEN-\d"]}}
        self.write("ontology.ttl", ONTOLOGY)
        self.write("one.ttl", RECORDS)
        self.write("two.ttl", ':c a :Part ; rdfs:label "Gamma" .')
        self.write("shapes.ttl", SHAPES)
        self.config: dict[str, Any] = {
            "v": 1, "release": "test", "mapping": "1.0",
            "namespaces": {"https://example.org/t/": ""},
            "policy": "policy.json", "shapes": "shapes.ttl",
            "rules": ["subproperty", "subclass", "domain", "range", "chain"], "freshDays": 30,
            "graphs": [
                self.graph("words", "ontology", "common", ["ontology.ttl"]),
                self.graph("one", "records", "first", ["one.ttl"]),
                self.graph("two", "records", "second", ["two.ttl"]),
            ],
        }

    @staticmethod
    def graph(key: str, role: str, audience: str, files: list[str]) -> dict[str, Any]:
        graph: dict[str, Any] = {
            "id": key, "role": role, "origin": f"Origin {key}", "audience": audience,
            "version": "1", "sourceAt": "2026-12-29T09:00:00Z",
            "files": [{"path": name} for name in files]}
        if role == "records":
            graph.update(ontology="words", conclusions={"id": f"{key}-c", "origin": "Worked out"})
        return graph

    def write(self, name: str, turtle: str) -> None:
        (self.folder / name).write_text(PREFIXES + turtle, encoding="utf-8")

    def write_text(self, name: str, text: str) -> None:
        (self.folder / name).write_text(text, encoding="utf-8")

    def save(self) -> Path:
        (self.folder / "policy.json").write_text(json.dumps(self.policy))
        path = self.folder / "config.json"
        path.write_text(json.dumps(self.config))
        return path

    def publish(self, at: str = AT, **versions: str) -> dict[str, dict[str, Any]]:
        """Publish with new versions for some graphs, and return the entries by graph."""
        for graph in self.config["graphs"]:
            if graph["id"] in versions:
                graph["version"] = versions[graph["id"]]
        return by_id(publish(self.save(), self.store, at).manifest)

    def live(self) -> dict[str, dict[str, Any]]:
        return by_id(self.store.manifest(self.store.live().current))

    def file(self, entry: dict[str, Any]) -> "GraphView":
        return GraphView(self.store, entry)

    def snapshot(self) -> dict[str, bytes]:
        """Every file in the release directory but the empty lock files."""
        return {str(path.relative_to(self.store.root)): path.read_bytes()
                for path in self.store.root.rglob("*")
                if path.is_file() and path.suffix != ".lock"}

    def command(self, *arguments: str) -> tuple[int, str]:
        """Run the command line and return its exit code and everything it printed."""
        output = StringIO()
        with (patch("sys.argv", ["release", *arguments, "--to", str(self.store.root)]),
              redirect_stdout(output), redirect_stderr(output)):
            code = main()
        return code, output.getvalue()


class GraphView:
    """A GraphFile with its positions turned back into identifiers."""

    def __init__(self, store: Store, entry: dict[str, Any]) -> None:
        self.raw = json.loads(store.read("graphs", entry["sha256"]))
        terms = self.raw["terms"]
        flat = self.raw["facts"]
        self.facts = [tuple(terms[i] for i in flat[n:n + 3]) for n in range(0, len(flat), 3)]
        self.labels = dict(zip(terms, self.raw["labels"]))
        self.types = {key: terms[i] if i >= 0 else None
                      for key, i in zip(terms, self.raw["types"])}
        self.values = [(terms[s], terms[p], *rest) for s, p, *rest in self.raw["values"]]
        self.notes = [(terms[i], reason, text) for i, reason, text in self.raw["notes"]]
        self.proofs = {fact: (terms[rule], records, ontology)
                       for fact, (rule, records, ontology, *_)
                       in zip(self.facts, self.raw.get("proofs", []))}


def by_id(manifest: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {entry["id"]: entry for entry in manifest["graphs"]}
