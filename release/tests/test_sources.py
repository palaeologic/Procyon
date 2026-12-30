"""Conclusions that rest on several record graphs: who said what, and who never meets."""

from typing import Any
import unittest
from unittest.mock import patch

from release.content import canonical
from release.errors import ReleaseError
from release.publish import mark_late, quarantine, rollback
from release.store import Active
from release.tests.support import ReleaseCase
from release.verify import verify

LATER = "2027-01-02T09:00:00Z"
ONTOLOGY = "".join(f':{name} a owl:Class ; rdfs:label "{name}" .\n' for name in (
    "Marker", "Molecule", "Cell", "Antibody")) + "".join(
    f':{name} a owl:ObjectProperty ; rdfs:label "{name}" .\n' for name in ("finds", "expresses")
) + ':gene a owl:DatatypeProperty ; rdfs:label "Gene" .\n'
LAB = """
:ab a :Antibody ; rdfs:label "Antibody 1" ; :finds :m .
:m a :Marker ; rdfs:label "Marker 1" ; :gene "G1" .
:odd a :Marker ; rdfs:label "Marker 2" ; :gene "G2" .
"""
CELLS = """
:cd3 a :Molecule ; rdfs:label "CD3" ; :gene "G1" .
:t a :Cell ; rdfs:label "T cell" ; :expresses :cd3 .
"""
RULES = """PREFIX : <https://example.org/t/>
PREFIX owl: <http://www.w3.org/2002/07/owl#>
RULE "The same gene" "Two things with the same gene are the same."
IF { ?marker :gene ?gene . ?molecule a :Molecule . ?molecule :gene ?gene .
     FILTER(?marker != ?molecule) }
THEN { ?marker owl:sameAs ?molecule }
RULE "Cells that carry a marker" "A cell that expresses a molecule carries its marker."
IF { ?marker owl:sameAs ?molecule . ?cell :expresses ?molecule . ?marker a :Marker }
THEN { ?cell :expresses ?marker }
"""


class SourceCase(ReleaseCase):
    def setUp(self) -> None:
        super().setUp()
        self.write("ontology.ttl", ONTOLOGY)
        self.write("lab.ttl", LAB)
        self.write("cells.ttl", CELLS)
        self.write_text("own.rules", RULES)
        words, *_ = self.config["graphs"]
        words["ownRules"] = "own.rules"
        self.config["rules"] = ["subclass", "same"]
        self.config["graphs"] = [words, *(
            self.graph(key, "records", "first", [f"{key}.ttl"]) for key in ("lab", "cells"))]
        for graph in self.config["graphs"][1:]:
            del graph["conclusions"]
        self.joint = {"id": "joint", "role": "conclusions", "origin": "Worked out",
                      "from": ["lab", "cells"]}
        self.config["graphs"].append(self.joint)

    def premises(self) -> dict[tuple, list[tuple[str, tuple]]]:
        """Each conclusion with its statements about records, and the graph of each of them."""
        live = self.live()
        found = self.file(live["joint"])
        statements = [
            (need["id"], one) for need in live["joint"]["requires"][:-1]
            for graph in [self.file(live[need["id"]])] for one in [*graph.facts, *graph.values]]
        statements += [("joint", fact) for fact in found.facts]
        return {fact: [statements[i] for i in numbers]
                for fact, (_, numbers, _) in found.proofs.items()}

    def rdf(self, key: str) -> str:
        return self.store.read("rdf", self.live()[key]["rdf"]).decode()


class JointTests(SourceCase):
    def test_each_premise_keeps_its_own_source(self) -> None:
        entries = self.publish(lab="7", cells="2.0")
        self.assertEqual([need["id"] for need in entries["joint"]["requires"]],
                         ["cells", "lab", "words"])
        self.assertEqual(entries["joint"]["version"], "2.0+7+1")
        self.assertEqual(entries["joint"]["audience"], "first")
        self.assertEqual(self.premises(), {
            ("m", "owl_sameAs", "cd3"): [
                ("lab", ("m", "gene", "G1", "", "")), ("cells", ("cd3", "rdf_type", "Molecule")),
                ("cells", ("cd3", "gene", "G1", "", ""))],
            ("cd3", "owl_sameAs", "m"): [("joint", ("m", "owl_sameAs", "cd3"))],
            ("t", "expresses", "m"): [
                ("joint", ("m", "owl_sameAs", "cd3")), ("cells", ("t", "expresses", "cd3")),
                ("lab", ("m", "rdf_type", "Marker"))]})
        said = self.rdf("joint")
        self.assertIn("<urn:procyon:statement:cells@2.0:t:expresses:cd3>", said)
        self.assertIn("<urn:procyon:statement:lab@7:m:gene:~", said)
        self.assertIn("<urn:procyon:statement:joint@2.0+7+1:t:expresses:m>", said)
        self.assertEqual(verify(self.store), 4)

    def test_what_two_sources_say_counts_once_and_names_the_first(self) -> None:
        self.write("lab.ttl", LAB + ':t a :Cell ; rdfs:label "T cell" ; :expresses :cd3 .'
                   ' :cd3 a :Molecule ; rdfs:label "CD3 of the lab" ; :gene "G1", "G2" .')
        self.publish()
        premises = self.premises()
        self.assertEqual({fact for fact in premises if fact[1] == "expresses"},
                         {("t", "expresses", "m"), ("t", "expresses", "odd")})
        self.assertIn(("cells", ("t", "expresses", "cd3")), premises["t", "expresses", "m"])
        # The first source says less than the second, whose part is still found.
        self.assertIn(("lab", ("cd3", "gene", "G2", "", "")), premises["odd", "owl_sameAs", "cd3"])
        self.assertEqual(verify(self.store), 4)

    def test_the_order_in_the_configuration_never_matters(self) -> None:
        self.publish()
        name = self.store.live().current
        words, lab, cells, joint = self.config["graphs"]
        joint["from"] = ["cells", "lab"]
        self.publish()
        self.assertEqual(self.store.live().current, name)
        self.config["graphs"] = [joint, lab, words, cells]
        entries = self.publish()
        self.assertEqual(list(entries), ["words", "lab", "cells", "joint"])

    def test_one_source_gives_the_same_bytes_in_either_form(self) -> None:
        self.config["graphs"] = self.config["graphs"][:2]
        self.config["graphs"][1]["conclusions"] = {"id": "joint", "origin": "Worked out"}
        self.write("lab.ttl", LAB + CELLS)
        self.publish()
        name = self.store.live().current
        del self.config["graphs"][1]["conclusions"]
        self.config["graphs"].append({**self.joint, "from": ["lab"]})
        self.publish()
        self.assertEqual(self.store.live().current, name)

    def test_a_new_version_of_one_source_leaves_the_other_alone(self) -> None:
        first = self.publish()
        self.write("lab.ttl", LAB.replace("G2", "G1"))
        self.config["graphs"][1]["sourceAt"] = LATER
        second = self.publish(at=LATER, lab="2")
        self.assertEqual({key for key in second if second[key] != first[key]}, {"lab", "joint"})
        self.assertEqual(second["joint"]["version"], "1+2+1")
        self.assertEqual(second["joint"]["before"], first["joint"])
        self.assertEqual(second["joint"]["sourceAt"], LATER)
        self.assertIn(("t", "expresses", "odd"), self.premises())
        self.assertEqual(verify(self.store), 4 + 2)
        rollback(self.store)
        self.assertEqual(self.live(), first)
        self.assertEqual(verify(self.store), 4)

    def test_a_version_is_new_even_if_those_of_the_sources_stay_the_same(self) -> None:
        first = self.publish()
        self.assertEqual(first["joint"]["version"], "1+1+1")
        # Another source takes the place of one, with the same version.
        self.write("more.ttl", CELLS.replace("T cell", "B cell"))
        self.config["graphs"][2].update(id="more", files=[{"path": "more.ttl"}])
        self.joint["from"] = ["lab", "more"]
        second = self.publish(at=LATER)
        self.assertEqual(second["joint"]["version"], "1+1+1-2")
        self.assertEqual((second["joint"]["before"], second["lab"]), (first["joint"], first["lab"]))
        self.assertEqual(self.publish(at="2027-02-01T09:00:00Z"), second)
        self.assertEqual(verify(self.store), 4 + 2)
        # Another reasoner can make something else of the same sources.
        with (patch("release.build.VERSION", "1.1"), patch("release.rdf.VERSION", "1.1"),
              patch("release.reasoner.VERSION", "1.1"), patch("release.verify.VERSION", "1.1")):
            third = self.publish(at="2027-03-01T09:00:00Z")
            self.assertEqual({key for key in third if third[key] != second[key]}, {"joint"})
            self.assertEqual(third["joint"]["version"], "1+1+1-3")
            self.assertEqual(self.publish(at="2027-04-01T09:00:00Z"), third)

    def test_a_long_version_becomes_a_digest_that_changes_with_each_source(self) -> None:
        found = {self.publish(lab=lab, cells="c" * 40)["joint"]["version"]
                 for lab in ("a" * 40, "b" * 40)}
        self.assertEqual(len(found), 2)
        for version in found:
            self.assertRegex(version, "^[0-9a-f]{16}$")

    def test_marks_on_one_source_cover_what_rests_on_it(self) -> None:
        self.publish()
        mark_late(self.store, "cells")
        self.assertEqual(self.store.live().late, ["cells", "joint"])
        quarantine(self.store, "lab")
        self.assertEqual(self.store.live().quarantined, ["joint", "lab"])


class SeparationTests(SourceCase):
    """No conclusion ever combines two audiences."""

    def refused(self, message: str) -> None:
        with self.assertRaises(ReleaseError) as raised:
            self.publish()
        self.assertEqual(str(raised.exception), message)
        self.assertIsNone(self.store.active())

    def test_what_a_joint_graph_cannot_rest_on(self) -> None:
        words, lab, cells, joint = self.config["graphs"]
        cells["audience"] = "second"
        self.refused("joint: its sources have different audiences, "
                     "and conclusions never combine two")
        cells.update(audience="first", ontology="others")
        self.config["graphs"].append(self.graph("others", "ontology", "common", ["ontology.ttl"]))
        self.refused("joint: its sources rest on different ontologies")
        self.config["graphs"].pop()
        cells["ontology"] = "words"
        for names, message in (
                ([], "from is empty"), (["lab", "none"], "from names something that is no record "
                                        "graph of this release"),
                (["lab", "words"], "from names something that is no record graph of this release"),
                (["lab", "joint"], "from names something that is no record graph of this release"),
                (["lab", "cells", "lab"], "from names a graph twice"),
                ([1], "from is not allowed"), ("lab", "from has the wrong type")):
            with self.subTest(names):
                joint["from"] = names
                self.refused(("config.json: graphs[3]: " if "allowed" in message or "wrong"
                              in message else "joint: ") + message)
        joint["from"] = ["lab", "cells"]
        lab["conclusions"] = {"id": "own", "origin": "Worked out"}
        self.refused("joint: lab has its conclusions calculated elsewhere already")
        del lab["conclusions"]
        self.config["graphs"].append({**joint, "id": "again", "from": ["lab"]})
        self.refused("again: lab has its conclusions calculated elsewhere already")
        self.config["graphs"].pop()
        joint["version"] = "1"
        self.refused("config.json: graphs[3]: unknown field (1)")

    def test_a_manifest_that_mixes_audiences_is_never_verified(self) -> None:
        self.publish()
        manifest: dict[str, Any] = self.store.manifest(self.store.live().current)
        next(one for one in manifest["graphs"] if one["id"] == "lab")["audience"] = "second"
        with self.store.writing():
            self.store.activate(Active(self.store.put("manifests", [canonical(manifest)])))
        with self.assertRaisesRegex(ReleaseError, "^joint: rests on another audience$"):
            verify(self.store)

    def test_two_audiences_side_by_side_never_meet(self) -> None:
        """The same data and rules, but each source for itself: nothing follows from both."""
        self.config["graphs"].pop()
        for graph, audience in zip(self.config["graphs"][1:], ("first", "second")):
            graph.update(audience=audience, conclusions={
                "id": graph["id"] + "-c", "origin": "Worked out"})
        entries = self.publish()
        self.assertEqual([entries[key]["counts"]["facts"] for key in ("lab-c", "cells-c")], [0, 0])
        for key, other in (("lab-c", "cells"), ("cells-c", "lab")):
            self.assertNotIn(other, [need["id"] for need in entries[key]["requires"]])


if __name__ == "__main__":
    unittest.main()
