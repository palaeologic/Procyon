"""The facts about the demo that other parts of Procyon rely on."""

from hashlib import sha256
import json
from pathlib import Path
import re
from tempfile import TemporaryDirectory
from typing import Any
import unittest

import pyoxigraph

from release.config import load
from release.publish import publish
from release.store import Store
from release.terms import COMMON, STANDARD
from release.tests.support import AT, DEMO, GraphView, by_id

NOT_EVIDENCE = "no evidence of safety, potency, specificity or clinical suitability"


class DemoTests(unittest.TestCase):
    store: Store
    entries: list[dict[str, dict[str, Any]]]
    graphs: list[dict[str, GraphView]]

    @classmethod
    def setUpClass(cls) -> None:
        temporary = TemporaryDirectory()
        cls.addClassCleanup(temporary.cleanup)
        cls.store = Store(Path(temporary.name))
        cls.entries = [by_id(publish(DEMO / f"release-{n}.json", cls.store, AT).manifest)
                       for n in (1, 2)]
        cls.graphs = [{key: GraphView(cls.store, entry) for key, entry in entries.items()}
                      for entries in cls.entries]

    def links(self, graph: GraphView, subject: str, predicate: str) -> set[str]:
        return {o for s, p, o in graph.facts if (s, p) == (subject, predicate)}

    def notes(self, graph: GraphView, reason: str) -> dict[str, str]:
        return {key: text for key, kind, text in graph.notes if kind == reason}

    def test_graphs_audiences_origins_and_versions(self) -> None:
        self.assertEqual(
            [(e["id"], e["audience"], e["origin"], e["kind"], e["version"])
             for e in self.entries[1].values()],
            [("definitions", "common", "Definitions", "Original", "1"),
             ("set-a", "standard", "Record set A", "Original", "2"),
             ("set-a-calculated", "standard", "Calculated from Record set A", "Calculated",
              "2+1"),
             ("set-b", "extended", "Record set B", "Original", "1"),
             ("set-b-calculated", "extended", "Calculated from Record set B", "Calculated",
              "1+1")])
        for key in ("definitions", "set-b", "set-b-calculated"):
            self.assertEqual(self.entries[0][key], self.entries[1][key])
        config = load(DEMO / "release-2.json")
        self.assertEqual(set(config.namespaces), {"https://example.org/procyon/demo/id/",
                                                  "https://example.org/procyon/demo/terms#"})
        self.assertEqual(set(config.namespaces.values()), {""})

    def test_one_dataset_of_named_graphs_gives_the_same_files(self) -> None:
        """A host that already releases named graphs points at them instead of splitting them up."""
        config = json.loads((DEMO / "release-2.json").read_text())
        with TemporaryDirectory() as name:
            folder = Path(name)
            for file in ("policy.json", "shapes.ttl"):
                (folder / file).write_bytes((DEMO / file).read_bytes())
            named, quads = {}, []
            for graph in config["graphs"]:
                iri = named[graph["id"]] = pyoxigraph.NamedNode(
                    f"https://host.example.org/graphs/{graph['id']}/7")
                quads += [pyoxigraph.Quad(quad.subject, quad.predicate, quad.object, iri)
                          for file in graph["files"]
                          for quad in pyoxigraph.parse(path=DEMO / file["path"])]
            data = pyoxigraph.serialize(quads, format=pyoxigraph.RdfFormat.N_QUADS)
            (folder / "released.nq").write_bytes(data)
            for graph in config["graphs"]:
                graph["files"] = [{"path": "released.nq", "graph": named[graph["id"]].value,
                                   "sha256": sha256(data).hexdigest()}]
            (folder / "release.json").write_text(json.dumps(config))
            entries = by_id(publish(folder / "release.json", Store(folder / "to"), AT).manifest)
        for key, entry in self.entries[1].items():
            self.assertEqual((entries[key]["sha256"], entries[key]["rdf"]),
                             (entry["sha256"], entry["rdf"]))

    def test_definitions(self) -> None:
        config = json.loads((DEMO / "release-2.json").read_text())
        graph = self.graphs[1]["definitions"]
        kinds = {key: kind for key, kind in zip(graph.raw["terms"], graph.raw["categories"])}
        own = {key for key in kinds if key not in STANDARD}
        for key in COMMON.keys() | {f"rule_{name}" for name in config["rules"]}:
            self.assertIn(key, kinds)
        self.assertEqual({key for key in own if kinds[key] == "class"},
                         {"Record", "Target", "Receptor", "Allele", "Peptide", "AntigenOrf",
                          "Collection"})
        self.assertEqual({key for key in own if kinds[key] == "relationship"},
                         {"recordedReceptor", "recordedAssociation", "includesPeptide",
                          "includesAllele", "derivedFrom", "cataloguedIn", "partOf",
                          "containedIn", "status", "recordedOn", "batch"})
        for key, label in (("Record", "Catalogue record"), ("AntigenOrf", "Antigen ORF"),
                           ("recordedReceptor", "Recorded receptor link"),
                           ("recordedAssociation", "Recorded association"),
                           ("containedIn", "Contained in")):
            self.assertEqual(graph.labels[key], label)
        for key in kinds.keys() - own:
            self.assertEqual(graph.labels[key], STANDARD[key].label)
        self.assertEqual({s for s, p, o in graph.facts if p == "rdfs_subClassOf"},
                         {"Target", "Receptor", "Allele", "Peptide", "AntigenOrf"})
        for fact in (("recordedReceptor", "rdfs_subPropertyOf", "recordedAssociation"),
                     ("containedIn", "procyon_chainOf", "partOf"),
                     ("derivedFrom", "rdfs_domain", "Peptide"),
                     ("derivedFrom", "rdfs_range", "AntigenOrf"),
                     ("cataloguedIn", "rdfs_range", "Collection")):
            self.assertIn(fact, graph.facts)
        self.assertEqual({(s, value) for s, _, value, *_ in graph.values},
                         {("status", "string"), ("recordedOn", "date"), ("batch", "integer")})
        for key in ("recordedReceptor", "recordedAssociation"):
            position = str(graph.raw["terms"].index(key))
            self.assertIn(NOT_EVIDENCE, graph.raw["descriptions"][position])

    def test_target014_and_the_addition(self) -> None:
        first, second = (graphs["set-a"] for graphs in self.graphs)
        expected = {f"receptor{i:03}" for i in range(1, 27)}
        self.assertEqual(self.links(second, "target014", "recordedReceptor"), expected)
        self.assertEqual(set(second.facts) - set(first.facts),
                         {("target014", "recordedReceptor", "receptor026")})
        self.assertLessEqual(set(first.facts), set(second.facts))
        self.assertEqual(first.labels, second.labels)
        self.assertEqual(self.links(second, "target014", "includesPeptide"), {"peptide042"})
        self.assertEqual(self.links(second, "target014", "includesAllele"), {"allele007"})
        self.assertEqual(self.links(second, "peptide042", "derivedFrom"), {"orf006"})
        calculated = [set(graphs["set-a-calculated"].facts) for graphs in self.graphs]
        self.assertEqual(calculated[1] - calculated[0],
                         {("target014", "recordedAssociation", "receptor026")})
        self.assertEqual(
            self.links(self.graphs[1]["set-a-calculated"], "target014", "recordedAssociation"),
            expected)

    def test_records_of_set_a(self) -> None:
        graph = self.graphs[1]["set-a"]
        keys = set(graph.labels)
        self.assertEqual({key for key in keys if key.startswith("target")},
                         {f"target{i:03}" for i in range(1, 25)})
        self.assertEqual({key for key in keys if key.startswith("receptor")},
                         {f"receptor{i:03}" for i in range(1, 121) if i != 27})
        self.assertEqual({key for key in keys if key.startswith("collection")},
                         {f"collection{i:02}" for i in range(1, 7)})
        self.assertTrue(190 <= len(keys) <= 215)
        for key, label in (("target014", "Target 014"), ("receptor008", "Receptor 008"),
                           ("orf006", "Antigen ORF 006")):
            self.assertEqual(graph.labels[key], label)
        for i in range(1, 25):
            alleles = self.links(graph, f"target{i:03}", "includesAllele")
            self.assertEqual(len(alleles), 0 if i == 15 else 1)
            if i != 14:
                count = len(self.links(graph, f"target{i:03}", "recordedReceptor"))
                self.assertTrue(1 <= count <= 14)
        matches = [(s[:-3], p, o[:-3]) for s, p, o in graph.facts if p.startswith("skos_")]
        self.assertEqual(sorted(matches), [("allele", "skos_closeMatch", "allele"),
                                           ("orf", "skos_exactMatch", "orf")])

    def test_notes(self) -> None:
        graph = self.graphs[1]["set-a"]
        self.assertEqual(self.notes(graph, "repeated"), {
            "target014": "The source states the link to Receptor 008 more than once. "
                         "It is counted once."})
        self.assertEqual(self.notes(graph, "uncertain"), {
            "target014": "An uncertain match is waiting for review. No link has been made."})
        self.assertEqual(self.notes(graph, "missing"),
                         {"target015": "No allele is recorded for this target."})
        self.assertEqual(set(self.notes(self.graphs[1]["set-a-calculated"], "limit")),
                         {"collection01"})
        self.assertEqual(self.graphs[1]["set-b"].notes, [])

    def test_the_class_of_receptor025_is_calculated(self) -> None:
        self.assertIsNone(self.graphs[1]["set-a"].types["receptor025"])
        proof = self.graphs[1]["set-a-calculated"].proofs["receptor025", "rdf_type", "Receptor"]
        self.assertEqual(proof[0], "rule_range")

    def test_collections_form_a_chain_of_five(self) -> None:
        names = [f"collection{i:02}" for i in range(1, 7)]
        links = {(s, o) for s, p, o in self.graphs[1]["set-a"].facts if p == "partOf"}
        self.assertEqual(links, set(zip(names, names[1:])))
        self.assertEqual(
            self.links(self.graphs[1]["set-a-calculated"], "collection01", "containedIn"),
            set(names[2:5]))

    def test_set_b_and_what_set_a_must_not_mention(self) -> None:
        a, b = self.graphs[1]["set-a"], self.graphs[1]["set-b"]
        self.assertEqual(self.links(b, "target014", "recordedReceptor"), {"receptor027"})
        self.assertEqual((b.labels["target014"], b.types["target014"]),
                         (a.labels["target014"], a.types["target014"]))
        self.assertEqual(len(self.links(b, "target030", "recordedReceptor")), 3)
        hidden = set(b.labels) - {"target014"}
        for graph in (a, self.graphs[1]["set-a-calculated"], self.graphs[1]["definitions"]):
            self.assertFalse(hidden & set(graph.raw["terms"]))
        for key in ("set-a", "set-a-calculated", "definitions"):
            rdf = self.store.read("rdf", self.entries[1][key]["rdf"]).decode()
            self.assertFalse([name for name in hidden if re.search(rf"/{name}\b", rdf)])

    def test_the_approved_list_matches_a_fresh_build(self) -> None:
        entries = [entry for entries in self.entries for entry in entries.values()]
        built = {(folder, entry[key]) for entry in entries
                 for folder, key in (("graphs", "sha256"), ("rdf", "rdf"))}
        self.assertEqual(json.loads((DEMO / "approved.json").read_text()),
                         sorted(name for _, name in built))
        for folder, name in built:
            data = self.store.path(folder, name).read_bytes()
            self.assertEqual(sha256(data).hexdigest(), name)


if __name__ == "__main__":
    unittest.main()
