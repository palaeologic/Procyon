"""Everything Release refuses, with messages that never repeat what they refuse."""

from collections.abc import Callable
import unittest
from unittest.mock import patch

from release.errors import ReleaseError
from release.terms import SWITCHES
from release.tests.support import AT, ONTOLOGY, RECORDS, SHAPES, ReleaseCase

# Every refused statement below mentions this word, so finding it in a message is a leak.
CANARY = "canary"


class RefusalCase(ReleaseCase):
    def refused(self, message: str) -> None:
        """The command line fails with this message, and nothing goes live."""
        code, output = self.command("publish", str(self.save()), "--at", AT)
        self.assertEqual(code, 1, output)
        self.assertIn(message, output)
        self.assertNotIn(CANARY, output.lower())
        self.assertNotIn("example.org", output)
        self.assertIsNone(self.store.active())

    def refused_records(self, turtle: str, message: str) -> None:
        self.write("one.ttl", RECORDS + turtle)
        self.refused(message)


class StatementTests(RefusalCase):
    def test_prohibited_predicate(self) -> None:
        self.refused_records(':a :secret "canary" .',
                             "one.ttl: prohibited predicate (1 statement)")

    def test_prohibited_predicate_in_the_ontology(self) -> None:
        self.write("ontology.ttl", ONTOLOGY + ':secret a rdf:Property ; rdfs:label "canary" .')
        self.refused("ontology.ttl: prohibited predicate (2 statements)")

    def test_pattern_in_a_label_a_value_and_a_note(self) -> None:
        for turtle in (':canary rdfs:label "canary FORBIDDEN-1" .',
                       ':a :size "canary FORBIDDEN-1" .',
                       ':a rdfs:comment "canary FORBIDDEN-1" .',
                       ':a procyon:note "canary FORBIDDEN-1" .',
                       ':canary-FORBIDDEN-1 :size 1 .'):
            with self.subTest(turtle):
                self.refused_records(turtle, "one.ttl: prohibited pattern (1 statement)")

    def test_pattern_in_a_statement_the_ontology_would_leave_out(self) -> None:
        self.write("ontology.ttl", ONTOLOGY + ':canary owl:versionInfo "FORBIDDEN-1" .')
        self.refused("ontology.ttl: prohibited pattern (1 statement)")

    def test_pattern_in_a_message_of_a_shape(self) -> None:
        self.write("shapes.ttl", """:S a sh:PropertyShape ; sh:targetClass :Thing ; sh:path :holds ;
            sh:minCount 2 ; sh:severity sh:Warning ; sh:message "canary FORBIDDEN-1" .""")
        self.refused("one: prohibited pattern in generated text (1)")

    def test_blank_nodes(self) -> None:
        self.refused_records(':a :holds [ rdfs:label "canary" ] .',
                             "one.ttl: blank node (2 statements)")

    def test_statements_about_statements(self) -> None:
        self.refused_records(":a :holds <<( :a :holds :canary )>> .", "one.ttl: quoted statement")

    def test_undeclared_predicate_and_class(self) -> None:
        self.refused_records(':a :canary "canary" .',
                             "one.ttl: undeclared predicate (1 statement)")
        self.refused_records(":a a :Canary .",
                             "one.ttl: class that the ontology doesn't declare (1 statement)")

    def test_schema_predicates_in_a_record_graph(self) -> None:
        self.refused_records(":a rdfs:subClassOf :b .", "one.ttl: undeclared predicate")

    def test_link_to_a_record_that_is_not_described(self) -> None:
        self.refused_records(":a :holds :canary .",
                             "one.ttl: link to a record this graph doesn't describe (1 statement)")

    def test_link_to_a_record_that_only_another_graph_describes(self) -> None:
        self.refused_records(":a :holds :c .", "one.ttl: link to a record this graph doesn't")

    def test_records_need_one_plain_label(self) -> None:
        self.refused_records(":canary :size 1 .", "about a record without a label (1 statement)")
        self.refused_records(':a rdfs:label "canary" .', "second label, code or description")
        self.refused_records(":canary rdfs:label 1 .", "that is not plain text (1 statement)")
        self.refused_records(':canary rdfs:label " " .', "that is not plain text (1 statement)")

    def test_definitions_can_not_be_records(self) -> None:
        self.refused_records(':Thing rdfs:label "canary" .', "definition in a record graph")
        self.refused_records('rdf:type rdfs:label "canary" .', "definition in a record graph")

    def test_reserved_names(self) -> None:
        self.refused_records('<urn:procyon:proof:1> rdfs:label "canary" .', "reserved IRI")

    def test_unsupported_values(self) -> None:
        self.refused_records(':a :size "canary"^^:Canary .', "unsupported datatype")
        self.refused_records(':a :size "canary"@en--ltr .', "unsupported datatype")
        self.refused_records(':a skos:exactMatch "canary" .',
                             "literal where a record or class belongs")
        self.refused_records(":a skos:altLabel :b .", "other name that is not plain text")

    def test_texts_that_explorer_would_refuse(self) -> None:
        # The last one has fewer characters, but JavaScript counts each of them as two.
        for text in ("canary " * 600, "\U0001f426" * 2049):
            for predicate in ("rdfs:comment", "skos:altLabel", "procyon:note", ":size"):
                with self.subTest(predicate):
                    self.refused_records(f':a {predicate} "{text}" .',
                                         "text longer than 4,096 characters (1 statement)")

    def test_shacl_violation(self) -> None:
        long = "canary " * 10
        self.refused_records(f':canary rdfs:label "{long}" .', "one: SHACL violation (1)")

    def test_badly_written_values_do_not_reach_the_log(self) -> None:
        self.write("shapes.ttl", """:S a sh:PropertyShape ; sh:targetSubjectsOf :size ;
            sh:path :size ; sh:datatype xsd:integer .""")
        self.refused_records(':b :size "canary"^^xsd:integer .', "one: SHACL violation (1)")

    def test_warnings_need_a_message_of_their_own(self) -> None:
        self.write("shapes.ttl", """:S a sh:PropertyShape ; sh:targetClass :Thing ; sh:path :holds ;
            sh:minCount 2 ; sh:severity sh:Warning .""")
        self.refused("shapes.ttl: a warning needs one sh:message (1)")

    def test_only_a_missing_value_can_be_a_warning(self) -> None:
        self.write("shapes.ttl", """:S a sh:PropertyShape ; sh:targetClass :Thing ; sh:path :holds ;
            sh:maxCount 0 ; sh:severity sh:Warning ; sh:message "canary" .""")
        self.refused("one: SHACL violation (1)")

    def test_shapes_outside_shacl_core(self) -> None:
        self.write("shapes.ttl", SHAPES + ':canary sh:sparql [ sh:select "canary" ] .')
        self.refused("shapes.ttl: only SHACL Core without imports is supported")
        self.write("shapes.ttl", SHAPES + ":canary owl:imports :canary .")
        self.refused("shapes.ttl: only SHACL Core without imports is supported")
        self.write("shapes.ttl", SHAPES + ":canary sh:canary :canary .")
        self.refused("shapes.ttl: only SHACL Core without imports is supported")
        self.write("shapes.ttl", ":canary a :canary .")
        self.refused("shapes.ttl: holds no shapes")

    def test_two_iris_with_one_identifier(self) -> None:
        self.config["namespaces"]["https://example.org/other/"] = ""
        self.refused_records('<https://example.org/other/a> rdfs:label "canary" .',
                             "one: identifier shared by two IRIs (1 statement)")

    def test_an_identifier_of_a_standard_term(self) -> None:
        self.refused_records(':rdf_type rdfs:label "canary" .',
                             "one: identifier shared by two IRIs (1 statement)")

    def test_an_ontology_that_contradicts_itself(self) -> None:
        self.write("ontology.ttl", ONTOLOGY + ":Thing a rdf:Property .")
        self.refused("ontology.ttl: both a class and a relationship (1 statement)")
        self.write("ontology.ttl", ONTOLOGY + ":Canary a rdfs:Class .")
        self.refused("ontology.ttl: definition without a label (1 statement)")
        self.config["rules"] = list(SWITCHES)
        self.write("ontology.ttl", ONTOLOGY + """:canary a owl:ObjectProperty .
            :Thing rdfs:subClassOf [ owl:onProperty :canary ; owl:hasSelf true ] .""")
        self.refused("ontology.ttl: definition without a label (1 statement)")

    def test_syntax_errors_name_only_the_line(self) -> None:
        self.write("one.ttl", ':canary rdfs:label "canary')
        self.refused("one.ttl: not valid Turtle at line")

    def test_several_problems_are_reported_together(self) -> None:
        self.write("one.ttl", RECORDS + ':a :canary 1 ; :secret 1 ; :holds [] .')
        code, output = self.command("publish", str(self.save()))
        self.assertEqual((code, output.count("one.ttl: ")), (1, 3))

    def test_unexpected_errors_print_a_generic_line(self) -> None:
        with patch("release.build.infer", side_effect=RuntimeError(CANARY)):
            self.refused("Failed for an unexpected reason.")


class FileTests(RefusalCase):
    def test_formats(self) -> None:
        for name in ("one.jsonld", "one.rdf", "one.json", "one"):
            self.config["graphs"][1]["files"] = [{"path": name}]
            self.refused("config.json: graphs[1].files[0]: unsupported format")

    def test_expected_digest(self) -> None:
        self.config["graphs"][1]["files"][0]["sha256"] = "0" * 64
        self.refused("one.ttl: SHA-256 differs from the configuration")

    def test_missing_file(self) -> None:
        self.config["graphs"][1]["files"][0]["path"] = "none.ttl"
        self.refused("none.ttl: cannot be read")

    def test_named_graphs(self) -> None:
        self.write("one.trig", f":g1 {{ {RECORDS} }} :g2 {{ :canary :canary :canary }}")
        files = self.config["graphs"][1]["files"] = [{"path": "one.trig"}]
        self.refused("one.trig: in a named graph that the configuration doesn't name")
        files[0]["graph"] = "https://example.org/t/g3"
        self.refused("one.trig: the configured graph is empty or absent")
        files[0]["graph"] = "https://example.org/t/g1"
        self.assertEqual(self.publish()["one"]["counts"]["items"], 2)


class ConfigTests(RefusalCase):
    def test_unknown_missing_and_mistyped_fields(self) -> None:
        changes: list[tuple[Callable[[], object], str]] = [
            (lambda: self.config.update(canary=1), "config.json: unknown field (1)"),
            (lambda: self.config["graphs"][1].update(audiense=CANARY), "graphs[1]: unknown field"),
            (lambda: self.config["graphs"][1]["files"][0].update(sha="x"), "files[0]: unknown"),
            (lambda: self.config["graphs"][1]["conclusions"].update(x=1), "conclusions: unknown"),
            (lambda: self.config["graphs"][0].update(ontology="words"), "graphs[0]: unknown"),
            (lambda: self.config.pop("policy"), "policy is missing"),
            (lambda: self.config.update(v=True), "v has the wrong type"),
            (lambda: self.config.update(v=2), "v must be 1"),
            (lambda: self.config.update(freshDays=0), "freshDays is not allowed"),
            (lambda: self.config.update(rules=["canary"]), "rules is not allowed"),
            (lambda: self.config.update(namespaces={"canary": ""}), "namespaces is not allowed"),
            (lambda: self.config["graphs"][1].update(version="canary 1"), "version is not"),
            (lambda: self.config["graphs"][1].update(sourceAt="2026-02-30T00:00:00Z"),
             "sourceAt is not allowed"),
            (lambda: self.config["graphs"][1].update(ontology="canary"), "is not in this release"),
            (lambda: self.config["graphs"][1].update(id="two"), "two graphs share an id"),
            (lambda: self.policy.update(canary=1), "policy.json: unknown field (1)"),
            (lambda: self.policy["prohibited"].update(patterns=["(canary"]),
             "policy.json: patterns must be regular expressions"),
        ]
        for change, message in changes:
            with self.subTest(message):
                self.setUp()
                change()
                self.refused(message)

    def test_a_field_given_twice(self) -> None:
        path = self.save()
        path.write_text(path.read_text().replace('"v": 1,', '"v": 1, "v": 1,', 1))
        code, output = self.command("publish", str(path))
        self.assertEqual((code, "config.json: a field is given twice" in output), (1, True))

    def test_release_time(self) -> None:
        with self.assertRaisesRegex(ReleaseError, "--at"):
            self.publish(at="yesterday")


if __name__ == "__main__":
    unittest.main()
