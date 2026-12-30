"""Rebuild every live and earlier graph from its RDF and compare all bytes."""

from typing import Any

from .build import conclude, references
from .content import Content, project
from .errors import Problems, ReleaseError
from .ontology import Ontology, enabled_rules, read_ontology, released_rules
from .rdf import Evidence, export, read_released
from .reasoner import VERSION
from .records import RecordReader
from .store import Store, measure
from .terms import Names

Entry = dict[str, Any]


def verify(store: Store) -> int:
    """Check everything active.json leads to, and return the number of graphs rebuilt."""
    active = store.live()
    rebuilt: set[tuple[str, str]] = set()
    for name in [active.current, *active.previous]:
        manifest = store.manifest(name)
        if name == active.current and not set(active.late) <= {g["id"] for g in manifest["graphs"]}:
            raise ReleaseError("active.json: marks a graph as late that is not live")
        for entry in manifest["graphs"]:
            if "before" in entry:
                store.check("graphs", entry["before"]["sha256"])
                store.check("rdf", entry["before"]["rdf"])
        _Rebuild(store, manifest, rebuilt).run()
    return len(rebuilt)


class _Rebuild:
    def __init__(self, store: Store, manifest: dict[str, Any],
                 done: set[tuple[str, str]]) -> None:
        self._store = store
        self._entries = {entry["id"]: entry for entry in manifest["graphs"]}
        self._names = Names(manifest["namespaces"])
        self._done = done
        self._ontologies: dict[str, Ontology] = {}

    def run(self) -> None:
        by_role: dict[str, list[Entry]] = {"ontology": [], "records": [], "conclusions": []}
        for entry in self._entries.values():
            by_role[entry["role"]].append(entry)
        for entry in by_role["ontology"]:
            self._rebuild_ontology(entry)
        alone = {entry["id"]: entry for entry in by_role["records"]}
        for entry in by_role["conclusions"]:
            *records, ontology = self._sources(entry)
            self._rebuild_conclusions(entry, records, ontology)
            for source in records:
                alone.pop(source["id"], None)
        for entry in alone.values():
            self._rebuild_records(entry)

    def _rebuild_ontology(self, entry: Entry) -> None:
        name = f"rdf/{entry['rdf']}.nq"
        quads, notes = read_released(name, self._store.read("rdf", entry["rdf"]), entry["iri"])
        statements = [quad.triple for quad in quads]
        ontology = read_ontology(name, statements, self._names, enabled_rules(statements),
                                 lambda _: released_rules(name, statements))
        ontology.content.notes = [
            (self._names.id(iri), reason, text) for iri, reason, text in notes]
        ontology.content.arrange()
        self._ontologies[entry["id"]] = ontology
        self._compare(entry, ontology.content, [])

    def _rebuild_records(self, entry: Entry) -> Content:
        name = f"rdf/{entry['rdf']}.nq"
        source, = self._sources(entry)
        ontology = self._ontologies[source["id"]]
        quads, notes = read_released(name, self._store.read("rdf", entry["rdf"]), entry["iri"])
        reader = RecordReader(entry["id"], self._names, ontology,
                              ontology.content.labels.keys(), Problems())
        reader.read(name, quads)
        content = reader.finish(
            (self._names.id(iri), reason, text) for iri, reason, text in notes)
        content.arrange()
        self._compare(entry, content, [source])
        return content

    def _rebuild_conclusions(self, entry: Entry, records: list[Entry], ontology: Entry) -> None:
        if entry.get("reasoner") != VERSION:
            raise ReleaseError(f"{entry['id']}: made by another version of the reasoner")
        if any(source["audience"] != entry["audience"] for source in records):
            raise ReleaseError(f"{entry['id']}: rests on another audience")
        sources = [*records, ontology]
        conclusions, evidence = conclude(
            [self._rebuild_records(source) for source in records],
            self._ontologies[ontology["id"]],
            references(entry["id"], entry["version"], sources), entry["mapping"])
        self._compare(entry, conclusions, sources, evidence)

    def _sources(self, entry: Entry) -> list[Entry]:
        """What a graph rests on, in order: record graphs under conclusions, then the ontology."""
        found = [self._entries.get(required["id"]) for required in entry["requires"]]
        if None in found:
            raise ReleaseError(f"{entry['id']}: requires a graph that is not in its manifest")
        records = len(found) - 1 if entry["role"] == "conclusions" else 0
        if [source["role"] for source in found] != ["records"] * records + ["ontology"] or (
                entry["role"] == "conclusions" and not records):
            raise ReleaseError(f"{entry['id']}: requires graphs that it can't rest on")
        return found

    def _compare(self, entry: Entry, content: Content, sources: list[Entry],
                 evidence: Evidence | None = None) -> None:
        requires = [{"id": source["id"], "sha256": source["sha256"]} for source in sources]
        if entry["requires"] != requires or entry["counts"] != content.counts():
            raise ReleaseError(f"{entry['id']}: its manifest entry doesn't match its content")
        if (entry["sha256"], entry["rdf"]) not in self._done:
            self._store.check("graphs", entry["sha256"])
            self._store.check("rdf", entry["rdf"])
            if (measure("graphs", project(content, self._names)) != entry["sha256"]
                    or measure("rdf", export(content, self._names, entry["iri"], evidence))
                    != entry["rdf"]):
                raise ReleaseError(f"{entry['id']}: rebuilding it gives different bytes")
            self._done.add((entry["sha256"], entry["rdf"]))
