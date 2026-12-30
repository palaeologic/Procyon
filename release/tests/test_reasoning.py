"""Conclusions with several steps in a published release: files, RDF, fingerprints and verify."""

from hashlib import sha256
import json
import unittest

import pyoxigraph

from release.errors import ReleaseError
from release.terms import OWL, PROV, RDF, SWITCHES
from release.tests.support import ReleaseCase
from release.verify import verify

ONTOLOGY = """
:Thing a owl:Class ; rdfs:label "Thing" .
:Box a owl:Class ; rdfs:label "Box" ; rdfs:subClassOf :Thing .
:Ball a owl:Class ; rdfs:label "Ball" ; rdfs:subClassOf :Thing ; owl:disjointWith :Box .
:Case a owl:Class ; rdfs:label "Case" ; owl:equivalentClass :Box .
:in a owl:ObjectProperty, owl:TransitiveProperty ; rdfs:label "In" ; owl:inverseOf :holds .
:holds a owl:ObjectProperty ; rdfs:label "Holds" ; rdfs:domain :Box .
:near a owl:ObjectProperty, owl:SymmetricProperty ; rdfs:label "Near" .
:serial a owl:DatatypeProperty, owl:FunctionalProperty, owl:InverseFunctionalProperty ;
    rdfs:label "Serial number" ; rdfs:domain :Box .
"""
RECORDS = """
:a rdfs:label "Alpha" ; :in :b ; :near :c .
:b rdfs:label "Beta" ; :in :c ; :serial 7 .
:c rdfs:label "Gamma" ; :in :d ; :serial "07"^^xsd:integer .
:d rdfs:label "Delta" ; a :Ball .
"""


class ReasoningCase(ReleaseCase):
    rules = list(SWITCHES)

    def setUp(self) -> None:
        super().setUp()
        self.write("ontology.ttl", ONTOLOGY)
        self.write("one.ttl", RECORDS)
        self.write("two.ttl", ':x rdfs:label "Other" .')
        self.config["rules"] = self.rules

    def proofs(self) -> dict[tuple, tuple[str, list[tuple], list[tuple]]]:
        """Each conclusion about the first record graph, with its premises written out."""
        records, words, found = (self.file(self.live()[key]) for key in ("one", "words", "one-c"))
        statements = [*records.facts, *records.values, *found.facts]
        proofs = {}
        for fact, (rule, numbers, positions, *_) in zip(found.facts, found.raw["proofs"]):
            proofs[fact] = (found.raw["terms"][rule], [statements[i] for i in numbers],
                            [words.facts[i] for i in positions])
        return proofs


class ReleaseTests(ReasoningCase):
    def test_premises_are_numbered_through_facts_values_and_conclusions(self) -> None:
        self.publish()
        proofs = self.proofs()
        self.assertEqual(proofs["a", "in", "d"], (
            "rule_transitive", [("a", "in", "b"), ("b", "in", "d")],
            [("in", "rdf_type", "owl_TransitiveProperty")]))
        self.assertEqual(proofs["b", "rdf_type", "Box"], (
            "rule_attribute", [("b", "serial", "7", "integer", "")],
            [("serial", "rdfs_domain", "Box")]))
        self.assertEqual(proofs["d", "rdf_type", "Case"], (
            "rule_domain", [("d", "holds", "c")],
            [("holds", "rdfs_domain", "Box"), ("Case", "owl_equivalentClass", "Box")]))
        self.assertEqual(proofs["b", "owl_sameAs", "c"][0], "rule_inversefunctional")

    def test_only_a_proof_with_several_steps_says_how_many(self) -> None:
        found = self.file(self.publish()["one-c"])
        steps = {fact: proof[3:] for fact, proof in zip(found.facts, found.raw["proofs"])}
        self.assertEqual(steps["b", "in", "d"], [])
        self.assertEqual(steps["a", "in", "d"], [2])

    def test_verify_rebuilds_everything_from_the_rdf(self) -> None:
        self.publish()
        self.assertEqual(verify(self.store), 5)

    def test_the_rdf_links_a_proof_to_the_proofs_it_rests_on(self) -> None:
        entry = self.publish()["one-c"]
        store = pyoxigraph.Store()
        store.load(self.store.read("rdf", entry["rdf"]), pyoxigraph.RdfFormat.N_QUADS)

        def one(subject: str, predicate: str) -> str:
            quad, = store.quads_for_pattern(pyoxigraph.NamedNode(subject),
                                            pyoxigraph.NamedNode(predicate), None, None)
            return quad.object.value

        name = "urn:procyon:statement:one-c@1+1:"
        proof = one(name + "a:in:d", PROV + "wasGeneratedBy")
        self.assertEqual([one(proof, f"{RDF}_{n}") for n in (1, 2, 3)], [
            "urn:procyon:statement:one@1:a:in:b", name + "b:in:d",
            "urn:procyon:statement:words@1:in:rdf_type:owl_TransitiveProperty"])
        inner = one(name + "b:in:d", PROV + "wasGeneratedBy")
        text = "\n".join((
            "procyon-proof 1", "reasoner 1.0", "mapping 1.0", "rule rule_transitive",
            "conclusion a in d", "premise one@1 a in b",
            f"premise one-c@1+1 b in d {inner.rpartition(':')[2]}",
            "premise words@1 in rdf_type owl_TransitiveProperty"))
        self.assertEqual(proof, "urn:procyon:proof:" + sha256(text.encode()).hexdigest())
        mark = sha256(b"7\ninteger\n").hexdigest()[:16]
        self.assertEqual(one(one(name + "b:rdf_type:Box", PROV + "wasGeneratedBy"), RDF + "_1"),
                         f"urn:procyon:statement:one@1:b:serial:~{mark}")

    def test_a_contradiction_becomes_a_note_and_never_a_fact(self) -> None:
        found = self.file(self.publish()["one-c"])
        self.assertEqual(found.notes, [("d", "contradiction", (
            "“Delta is a Ball” and “Delta is a Box” can't both be true. "
            "Nothing is both a Ball and a Box."))])
        self.assertFalse([fact for fact in found.facts if "owl_Nothing" in fact])

    def test_a_note_that_the_policy_prohibits_stops_the_release(self) -> None:
        self.policy["prohibited"]["patterns"] = ["Ball” and"]
        with self.assertRaisesRegex(ReleaseError, "^one-c: prohibited pattern in generated"):
            self.publish()


class DefinitionTests(ReasoningCase):
    def test_the_ontology_declares_what_it_uses_and_no_more(self) -> None:
        words = self.file(self.publish()["words"])
        kinds = dict(zip(words.raw["terms"], words.raw["categories"]))
        self.assertEqual({key for key, kind in kinds.items() if kind == "rule"}, {
            f"rule_{name}" for name in (
                "subproperty", "subclass", "domain", "range", "chain", "attribute", "equivalent",
                "inverse", "symmetric", "transitive", "functional", "inversefunctional", "same",
                "contradictions")})
        self.assertEqual(kinds["owl_TransitiveProperty"], "class")
        self.assertIn("owl_differentFrom", kinds)
        self.assertNotIn("owl_AsymmetricProperty", kinds)
        self.assertIn("isn't copied", words.raw["descriptions"][
            str(words.raw["terms"].index("owl_sameAs"))])
        self.write("ontology.ttl", ':Thing a owl:Class ; rdfs:label "Thing" .')
        self.write("one.ttl", ':a rdfs:label "Alpha" .')
        words = self.file(self.publish(words="2", one="2")["words"])
        self.assertNotIn("rule_transitive", words.raw["terms"])
        self.assertIn("rule_same", words.raw["terms"])

    def test_what_is_not_switched_on_is_left_out_and_counted(self) -> None:
        self.config["rules"] = ["subclass"]
        code, output = self.command("check", str(self.save()))
        self.assertEqual(code, 0, output)
        # One for each of the seven statements that only another rule makes use of.
        self.assertIn("left out 7 statements", output)
        words = self.file(self.publish()["words"])
        self.assertEqual({fact[1] for fact in words.facts}, {"rdfs_subClassOf", "rdfs_domain"})
        self.assertFalse([term for term in words.raw["terms"] if term.startswith("owl_")
                          and term != "owl_sameAs"])

    def test_links_that_say_two_records_differ_need_the_rule_for_contradictions(self) -> None:
        self.write("one.ttl", RECORDS + ":a owl:differentFrom :b .")
        self.assertIn(("a", "owl_differentFrom", "b"), self.file(self.publish()["one"]).facts)
        self.config["rules"] = ["same"]
        with self.assertRaisesRegex(ReleaseError, "one.ttl: undeclared predicate"):
            self.publish(words="2", one="2")
        self.config["rules"] = ["contradictions"]
        self.write("one.ttl", RECORDS + ':a owl:differentFrom "b" .')
        with self.assertRaisesRegex(ReleaseError, "literal where a record or class belongs"):
            self.publish(words="3", one="3")


if __name__ == "__main__":
    unittest.main()
