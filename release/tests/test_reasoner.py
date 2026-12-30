"""Each rule, which explanation wins, chains, and the fingerprint in the specification."""

from collections.abc import Collection
from hashlib import sha256
from itertools import permutations
from pathlib import Path
from random import Random
import re
import unittest

from release.reasoner import Fact, Proof, fingerprint, infer
from release.terms import CHAIN, DOMAIN, RANGE, RULES, SUBCLASS, SUBPROPERTY, TYPE


def explain(records: list[Fact], ontology: list[Fact],
            rules: Collection[str] = RULES) -> dict[Fact, tuple[str, list[Fact]]]:
    """Every conclusion with its rule and its premises written out."""
    return {fact: (proof.rule, [*(records[i] for i in proof.records),
                                *(ontology[i] for i in proof.ontology)])
            for fact, proof in infer(records, ontology, rules).conclusions.items()}


def chain(length: int, link: str = "in") -> list[Fact]:
    return [(f"n{i}", link, f"n{i + 1}") for i in range(length)]


class RuleTests(unittest.TestCase):
    def test_broader_relationship_takes_any_number_of_steps(self) -> None:
        ontology = [("p", SUBPROPERTY, "q"), ("q", SUBPROPERTY, "r")]
        self.assertEqual(explain([("a", "p", "b")], ontology), {
            ("a", "q", "b"): ("rule_subproperty", [("a", "p", "b"), ontology[0]]),
            ("a", "r", "b"): ("rule_subproperty", [("a", "p", "b"), *ontology]),
        })

    def test_broader_class_takes_any_number_of_steps(self) -> None:
        ontology = [("A", SUBCLASS, "B"), ("B", SUBCLASS, "C")]
        self.assertEqual(explain([("a", TYPE, "A")], ontology), {
            ("a", TYPE, "B"): ("rule_subclass", [("a", TYPE, "A"), ontology[0]]),
            ("a", TYPE, "C"): ("rule_subclass", [("a", TYPE, "A"), *ontology]),
        })

    def test_domain_and_range_combine_steps_between_relationships_and_classes(self) -> None:
        steps = [("p", SUBPROPERTY, "q")]
        for side, record, rule in ((DOMAIN, "a", "rule_domain"), (RANGE, "b", "rule_range")):
            ontology = [*steps, ("q", side, "A"), ("A", SUBCLASS, "B")]
            found = explain([("a", "p", "b")], ontology, {rule})
            self.assertEqual(found, {
                (record, TYPE, "A"): (rule, [("a", "p", "b"), *ontology[:2]]),
                (record, TYPE, "B"): (rule, [("a", "p", "b"), *ontology]),
            })

    def test_what_the_source_states_is_not_concluded(self) -> None:
        records = [("a", "p", "b"), ("a", "q", "b")]
        self.assertEqual(explain(records, [("p", SUBPROPERTY, "q")]), {})

    def test_a_rule_that_is_off_concludes_nothing(self) -> None:
        self.assertEqual(explain([("a", "p", "b")], [("p", SUBPROPERTY, "q")], {"rule_range"}), {})

    def test_definitions_in_a_circle_end(self) -> None:
        ontology = [("p", SUBPROPERTY, "q"), ("q", SUBPROPERTY, "p")]
        self.assertEqual(set(explain([("a", "p", "b")], ontology)), {("a", "q", "b")})


class ExplanationTests(unittest.TestCase):
    def test_the_first_rule_wins_even_with_a_longer_proof(self) -> None:
        records = [("a", TYPE, "A"), ("a", "p", "b")]
        ontology = [("A", SUBCLASS, "B"), ("B", SUBCLASS, "C"), ("p", DOMAIN, "C")]
        self.assertEqual(explain(records, ontology)["a", TYPE, "C"][0], "rule_subclass")

    def test_then_the_fewest_facts_win(self) -> None:
        records = [("a", "k", "b"), ("a", "p", "b")]
        ontology = [("k", SUBPROPERTY, "m"), ("m", SUBPROPERTY, "z"), ("p", SUBPROPERTY, "z")]
        self.assertEqual(explain(records, ontology)["a", "z", "b"][1],
                         [("a", "p", "b"), ("p", SUBPROPERTY, "z")])

    def test_then_identifier_order_decides(self) -> None:
        records = [("a", "p", "c"), ("a", "p", "b"), ("a", "o", "d")]
        ontology = [("p", DOMAIN, "A"), ("o", DOMAIN, "A")]
        self.assertEqual(explain(records, ontology)["a", TYPE, "A"][1],
                         [("a", "o", "d"), ("o", DOMAIN, "A")])
        steps = [("p", SUBPROPERTY, "x"), ("p", SUBPROPERTY, "k"),
                 ("x", SUBPROPERTY, "z"), ("k", SUBPROPERTY, "z")]
        self.assertEqual(explain([("a", "p", "b")], steps)["a", "z", "b"][1],
                         [("a", "p", "b"), ("p", SUBPROPERTY, "k"), ("k", SUBPROPERTY, "z")])

    def test_the_order_of_the_input_never_matters(self) -> None:
        records = [*chain(5), ("n0", "in", "n3"), ("n0", TYPE, "A"), ("n1", "p", "n2")]
        ontology = [("up", CHAIN, "in"), ("A", SUBCLASS, "B"), ("p", RANGE, "A"),
                    ("p", SUBPROPERTY, "in")]
        expected = explain(records, ontology)
        random = Random(1)
        for shuffled in permutations(ontology):
            random.shuffle(records)
            self.assertEqual(explain(records, list(shuffled)), expected)


class ChainTests(unittest.TestCase):
    ontology = [("up", CHAIN, "in")]

    def test_two_to_four_links_and_no_more(self) -> None:
        found = infer(chain(6), self.ontology, RULES)
        self.assertEqual({(int(s[1]), int(o[1])) for s, _, o in found.conclusions},
                         {(i, j) for i in range(7) for j in range(7) if 2 <= j - i <= 4})
        self.assertEqual(found.unfinished, {"n0", "n1"})
        self.assertEqual(explain(chain(6), self.ontology)["n0", "up", "n4"],
                         ("rule_chain", [*chain(4), ("up", CHAIN, "in")]))

    def test_a_chain_of_exactly_four_is_complete(self) -> None:
        self.assertEqual(infer(chain(4), self.ontology, RULES).unfinished, set())

    def test_a_circle_never_leads_back_to_its_start(self) -> None:
        circle = [("a", "in", "b"), ("b", "in", "c"), ("c", "in", "a"), ("c", "in", "c")]
        found = infer(circle, self.ontology, RULES)
        self.assertEqual(set(found.conclusions),
                         {("a", "up", "c"), ("b", "up", "a"), ("c", "up", "b")})
        self.assertEqual(found.unfinished, set())

    def test_a_long_circle_is_unfinished(self) -> None:
        circle = [*chain(5), ("n5", "in", "n0")]
        found = infer(circle, self.ontology, RULES)
        self.assertEqual(len(found.unfinished), 6)
        self.assertNotIn(("n0", "up", "n0"), found.conclusions)

    def test_a_way_round_beside_a_direct_link_counts(self) -> None:
        records = [("a", "in", "d"), ("a", "in", "b"), ("b", "in", "c"), ("c", "in", "d"),
                   ("d", "in", "b")]
        self.assertEqual(explain(records, self.ontology)["a", "up", "d"][1],
                         [("a", "in", "b"), ("b", "in", "c"), ("c", "in", "d"), self.ontology[0]])

    def test_only_recorded_links_of_that_relationship_form_a_chain(self) -> None:
        ontology = [*self.ontology, ("p", SUBPROPERTY, "in")]
        self.assertNotIn(("n0", "up", "n2"), explain([("n0", "p", "n1"), ("n1", "in", "n2")],
                                                     ontology))


class FingerprintTests(unittest.TestCase):
    def test_the_example_in_the_specification(self) -> None:
        text = (Path(__file__).resolve().parents[2] / "docs/release.md").read_text()
        example = re.findall(r"```\n(procyon-proof 1\n.*?)\n```", text, re.DOTALL)[0]
        expected = sha256(example.encode()).hexdigest()
        records = [("target014", "recordedReceptor", "receptor008")]
        ontology = [("recordedReceptor", SUBPROPERTY, "recordedAssociation")]
        actual = fingerprint(("target014", "recordedAssociation", "receptor008"),
                             Proof("rule_subproperty", (0,), (0,)), records, ontology,
                             "set-a@2", "definitions@1", "1.0")
        self.assertEqual(actual, expected)
        self.assertIn(f"`{actual}`", text)


if __name__ == "__main__":
    unittest.main()
