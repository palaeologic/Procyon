"""What is written: the GraphFile, the RDF with its proofs, and `verify` on both."""

import json
from pathlib import Path
from typing import Any
import unittest
import warnings

from rdflib import Dataset, Graph, Literal, URIRef
from rdflib.namespace import DCTERMS, PROV, RDF, RDFS

from release.content import canonical
from release.errors import ReleaseError
from release.store import Active
from release.terms import CHAIN, CONCLUDES, PROCYON, RULES, STANDARD, Names
from release.tests.support import ONTOLOGY, RECORDS, ReleaseCase
from release.verify import verify

T = "https://example.org/t/"
VOCABULARY = Path(__file__).resolve().parents[2] / "vocab" / "procyon.ttl"
MANY = RECORDS + """
:a :holds :b ; :size 3 ; :size "3" ; skos:notation "A-1" ; rdfs:comment "Quotes \\" \\\\ \\n é" .
:b procyon:uncertain "Perhaps" ; procyon:note "Look" ; :size "drei"@de ; owl:sameAs :a .
:p0 rdfs:label "0" ; :in :p1 . :p1 rdfs:label "1" ; :in :p2 . :p2 rdfs:label "2" ; :in :p3 .
:p3 rdfs:label "3" ; :in :p4 . :p4 rdfs:label "4" ; :in :p5 . :p5 rdfs:label "5" .
"""


class FormatCase(ReleaseCase):
    def setUp(self) -> None:
        super().setUp()
        self.write("ontology.ttl", ONTOLOGY + """
            :in a rdf:Property ; rdfs:label "In" .
            :inside a rdf:Property ; rdfs:label "Inside" ; procyon:chainOf :in .""")
        self.write("one.ttl", MANY)
        self.write("shapes.ttl", """:S a sh:PropertyShape ; sh:targetSubjectsOf :holds ;
            sh:path rdfs:seeAlso ; sh:minCount 1 ; sh:severity sh:Warning ;
            sh:message "No reference." .""")
        self.entries = self.publish()


class GraphFileTests(FormatCase):
    def test_order_and_positions(self) -> None:
        for entry in self.entries.values():
            raw = self.file(entry).raw
            declared = len(raw["labels"])
            self.assertEqual(raw["terms"][:declared], sorted(raw["terms"][:declared]))
            self.assertEqual(raw["terms"][declared:], sorted(raw["terms"][declared:]))
            self.assertEqual(len(set(raw["terms"])), len(raw["terms"]))
            facts = [tuple(raw["facts"][n:n + 3]) for n in range(0, len(raw["facts"]), 3)]
            self.assertTrue(all(a < b for a, b in zip(facts, facts[1:])))
            self.assertEqual(entry["counts"], {
                "items": declared, "facts": len(facts), "values": len(raw["values"]),
                "notes": len(raw["notes"])})
            self.assertEqual("categories" in raw, entry["role"] == "ontology")
            self.assertEqual("proofs" in raw, entry["role"] == "conclusions")

    def test_values_notes_and_types(self) -> None:
        graph = self.file(self.entries["one"])
        self.assertEqual(graph.values, [
            ("a", "size", "3", "", ""), ("a", "size", "3", "integer", ""),
            ("b", "size", "drei", "", "de")])
        self.assertEqual([(key, reason) for key, reason, _ in graph.notes],
                         [("a", "missing"), ("a", "repeated"), ("b", "other"), ("b", "uncertain")])
        self.assertIn("repeats 2 statements", graph.notes[1][2])
        self.assertEqual((graph.types["a"], graph.types["b"]), ("Thing", None))
        self.assertEqual(self.file(self.entries["one-c"]).notes[0][:2], ("p0", "limit"))

    def test_the_narrowest_recorded_class_is_shown(self) -> None:
        self.write("one.ttl", RECORDS + ":a a :Part .")
        self.assertEqual(self.file(self.publish(one="2")["one"]).types["a"], "Part")

    def test_requires(self) -> None:
        sources = [{"id": key, "sha256": self.entries[key]["sha256"]} for key in ("one", "words")]
        self.assertEqual(self.entries["words"]["requires"], [])
        self.assertEqual(self.entries["one"]["requires"], sources[1:])
        self.assertEqual(self.entries["one-c"]["requires"], sources)

    def test_conclusions_stay_in_the_audience_of_their_records(self) -> None:
        for key in ("one", "two"):
            own, inferred = (self.file(self.entries[name]) for name in (key, f"{key}-c"))
            self.assertEqual(self.entries[key]["audience"], self.entries[f"{key}-c"]["audience"])
            allowed = {*own.raw["terms"], *self.file(self.entries["words"]).raw["terms"]}
            self.assertLessEqual(set(inferred.raw["terms"]), allowed)
        self.assertNotIn("c", self.file(self.entries["one-c"]).raw["terms"])
        self.assertNotIn("a", self.file(self.entries["two-c"]).raw["terms"])

    def test_other_iris_become_a_digest(self) -> None:
        names = Names({T: "t-"})
        self.assertEqual(names.id(T + "a"), "t-a")
        for iri in (T + "a/b", T + "x" * 70, "https://example.org/z"):
            self.assertRegex(names.id(iri), r"^x[A-Za-z0-9_-]{22}$")
        self.assertEqual(names.iri(names.id(T + "a/b")), T + "a/b")


class RdfTests(FormatCase):
    def rdf(self, key: str) -> Graph:
        dataset = Dataset()
        with warnings.catch_warnings():
            # rdflib's own parser still uses names that rdflib has deprecated.
            warnings.simplefilter("ignore", DeprecationWarning)
            dataset.parse(data=self.store.read("rdf", self.entries[key]["rdf"]), format="nquads")
        graph = dataset.graph(URIRef(self.entries[key]["iri"]))
        self.assertEqual(len(graph), sum(1 for _ in dataset.quads()))
        return graph

    def test_lines_are_sorted_and_distinct(self) -> None:
        for entry in self.entries.values():
            lines = self.store.read("rdf", entry["rdf"]).splitlines()
            self.assertEqual(lines, sorted(set(lines)))

    def test_records_read_back_as_they_were(self) -> None:
        graph = self.rdf("one")
        self.assertEqual(graph.value(URIRef(T + "a"), DCTERMS.description),
                         Literal('Quotes " \\ \n é'))
        notes = list(graph.subjects(RDF.type, URIRef(PROCYON + "Note")))
        self.assertEqual({str(graph.value(note, URIRef(PROCYON + "reason"))) for note in notes},
                         {"missing", "repeated"})
        self.assertEqual({graph.value(note, DCTERMS.subject) for note in notes}, {URIRef(T + "a")})

    def test_every_conclusion_has_an_ordered_proof(self) -> None:
        graph = self.rdf("one-c")
        view = self.file(self.entries["one-c"])
        records, words = (self.file(self.entries[key]).facts for key in ("one", "words"))
        for fact, (rule, from_records, from_words) in view.proofs.items():
            node = URIRef(f"urn:procyon:statement:one-c@1+1:{':'.join(fact)}")
            triple = tuple(graph.value(node, part)
                           for part in (RDF.subject, RDF.predicate, RDF.object))
            self.assertIn(triple, graph)
            proof = graph.value(node, PROV.wasGeneratedBy)
            self.assertRegex(str(proof), r"^urn:procyon:proof:[0-9a-f]{64}$")
            self.assertIn((proof, RDF.type, PROV.Activity), graph)
            premises = [f"urn:procyon:statement:one@1:{':'.join(records[i])}"
                        for i in from_records]
            premises += [f"urn:procyon:statement:words@1:{':'.join(words[i])}"
                         for i in from_words]
            self.assertEqual([str(graph.value(proof, RDF[f"_{n}"]))
                              for n in range(1, len(premises) + 1)], premises)
            self.assertEqual({str(used) for used in graph.objects(proof, PROV.used)},
                             set(premises))
            association = graph.value(proof, PROV.qualifiedAssociation)
            self.assertEqual(graph.value(association, PROV.hadPlan), URIRef(RULES[rule].iri))

    def test_a_configured_name_is_used(self) -> None:
        self.config["graphs"][1]["iri"] = "https://example.org/graphs/one"
        self.config["graphs"][1]["conclusions"]["iri"] = "https://example.org/graphs/one-c"
        self.entries = self.publish(one="2")
        for key in ("one", "one-c"):
            self.assertEqual(self.entries[key]["iri"], f"https://example.org/graphs/{key}")
            self.assertGreater(len(self.rdf(key)), 0)
        self.assertEqual(verify(self.store), 7)

    def test_the_vocabulary_matches_the_program(self) -> None:
        graph = Graph().parse(VOCABULARY)
        self.assertEqual(
            {str(term) for term in graph.subjects(RDFS.label)},
            {PROCYON + name for name in ("chainOf", "uncertain", "note", "Note", "reason",
                                         "ruleText", "concludes", *RULES)})
        for key in (CHAIN, CONCLUDES, *RULES):
            term = STANDARD[key]
            self.assertEqual(graph.value(URIRef(term.iri), RDFS.label), Literal(term.label))
            self.assertEqual(graph.value(URIRef(term.iri), RDFS.comment),
                             Literal(term.description))


class VerifyTests(FormatCase):
    def test_a_changed_byte_in_any_kind_of_file(self) -> None:
        self.write("two.ttl", ':c a :Part ; rdfs:label "Changed" .')
        self.publish(two="2")
        self.assertEqual(verify(self.store), 7)
        for name, data in self.snapshot().items():
            path = self.store.root / name
            for position in (len(data) // 3, len(data) - 2):
                changed = bytearray(data)
                changed[position] ^= 1
                path.write_bytes(changed)
                with self.subTest(name, position=position), self.assertRaises(ReleaseError):
                    verify(self.store)
            path.write_bytes(data)
        self.assertEqual(verify(self.store), 7)

    def republish(self, key: str, change: dict[str, Any]) -> None:
        """Make a consistent but false release: every digest matches, only the content is wrong."""
        manifest = self.store.manifest(self.store.live().current)
        for entry in manifest["graphs"]:
            if entry["id"] == key:
                entry.update(change)
        name = self.store.put("manifests", [canonical(manifest)])
        self.store.activate(Active(name))

    def test_a_projection_that_does_not_follow_from_the_rdf(self) -> None:
        raw = self.file(self.entries["one-c"]).raw
        raw["proofs"][0] = raw["proofs"][1]
        forged = self.store.put("graphs", [canonical(raw)])
        self.republish("one-c", {"sha256": forged})
        with self.assertRaisesRegex(ReleaseError, "^one-c: rebuilding it gives different bytes$"):
            verify(self.store)

    def test_rdf_that_does_not_match_its_proofs(self) -> None:
        data = self.store.read("rdf", self.entries["one-c"]["rdf"]).splitlines(keepends=True)
        self.republish("one-c", {"rdf": self.store.put("rdf", data[1:])})
        with self.assertRaisesRegex(ReleaseError, "^one-c: rebuilding it gives different bytes$"):
            verify(self.store)

    def test_a_wrong_count(self) -> None:
        self.republish("one", {"counts": {**self.entries["one"]["counts"], "facts": 1}})
        with self.assertRaisesRegex(ReleaseError, "^one: its manifest entry doesn't match"):
            verify(self.store)

    def test_files_of_replaced_versions_are_checked(self) -> None:
        entry = self.publish(two="2")["two"]
        self.assertEqual(entry["before"]["version"], "1")
        self.store.path("rdf", entry["before"]["rdf"]).unlink()
        with self.assertRaisesRegex(ReleaseError, "cannot be read"):
            verify(self.store)

    def test_active_json_is_canonical(self) -> None:
        path = self.store.root / "active.json"
        path.write_text(json.dumps(json.loads(path.read_text()), indent=1))
        with self.assertRaisesRegex(ReleaseError, "^active.json: not valid$"):
            verify(self.store)


if __name__ == "__main__":
    unittest.main()
