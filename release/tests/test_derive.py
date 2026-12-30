"""Conclusions that rest on other conclusions: each rule, the shortest proof, limits, circles."""

from random import Random
import unittest
from unittest.mock import patch

from release.reasoner import Fact, Rule, TooMany, infer
from release.rules import Test
from release.terms import (
    ASYMMETRIC, CHAIN, DIFFERENT, DISJOINT, DISJOINT_PROPERTY, DOMAIN, EQUIVALENT_CLASS,
    EQUIVALENT_PROPERTY, FUNCTIONAL, INVERSE, INVERSE_FUNCTIONAL, IRREFLEXIVE, NOTHING, RANGE,
    RULES, SAME, SUBCLASS, SUBPROPERTY, SYMMETRIC, TRANSITIVE, TYPE)
from release.tests.proofs import check, explain


def row(length: int, link: str = "in") -> list[Fact]:
    return [(f"n{i:02}", link, f"n{i + 1:02}") for i in range(length)]


class CharacteristicTests(unittest.TestCase):
    def test_inverse_works_from_either_side(self) -> None:
        ontology = [("partOf", INVERSE, "hasPart")]
        self.assertEqual(explain([("a", "partOf", "b"), ("c", "hasPart", "d")], ontology), {
            ("b", "hasPart", "a"): ("rule_inverse", [("a", "partOf", "b")], ontology),
            ("d", "partOf", "c"): ("rule_inverse", [("c", "hasPart", "d")], ontology)})

    def test_symmetric(self) -> None:
        ontology = [("near", TYPE, SYMMETRIC)]
        self.assertEqual(explain([("a", "near", "b"), ("a", "far", "c")], ontology), {
            ("b", "near", "a"): ("rule_symmetric", [("a", "near", "b")], ontology)})

    def test_transitive_goes_on_from_a_link_that_is_no_sum_itself(self) -> None:
        ontology = [("in", TYPE, TRANSITIVE)]
        found = explain(row(3), ontology)
        self.assertEqual(found, {
            ("n00", "in", "n02"): ("rule_transitive", row(3)[:2], ontology),
            ("n01", "in", "n03"): ("rule_transitive", row(3)[1:], ontology),
            ("n00", "in", "n03"): ("rule_transitive", [row(3)[0], ("n01", "in", "n03")],
                                   ontology)})

    def test_a_circle_of_transitive_links_leads_back_to_its_start(self) -> None:
        found = explain([("a", "in", "b"), ("b", "in", "a")], [("in", TYPE, TRANSITIVE)])
        self.assertEqual(set(found), {("a", "in", "a"), ("b", "in", "b")})

    def test_terms_that_mean_the_same(self) -> None:
        ontology = [("A", EQUIVALENT_CLASS, "B"), ("B", SUBCLASS, "C"),
                    ("p", EQUIVALENT_PROPERTY, "q"), ("q", DOMAIN, "D")]
        found = explain([("b", TYPE, "B"), ("a", TYPE, "A"), ("x", "q", "y"), ("v", "p", "w")],
                        ontology)
        self.assertEqual(found["b", TYPE, "A"][0], "rule_equivalent")
        self.assertEqual(found["b", TYPE, "C"], ("rule_subclass", [("b", TYPE, "B")],
                                                 [ontology[1]]))
        self.assertEqual(found["a", TYPE, "C"], ("rule_equivalent", [("a", TYPE, "A")],
                                                 ontology[:2]))
        self.assertEqual(found["x", "p", "y"][0], "rule_equivalent")
        self.assertEqual(found["v", TYPE, "D"], ("rule_domain", [("v", "p", "w")], ontology[2:]))

    def test_the_class_of_a_record_with_an_attribute(self) -> None:
        ontology = [("clone", DOMAIN, "Antibody"), ("Antibody", SUBCLASS, "Protein")]
        value = ("a", "clone", "7", "", "")
        found = explain([], ontology, values=[value])
        self.assertEqual(found["a", TYPE, "Protein"], ("rule_attribute", [value], ontology))
        self.assertEqual(explain([], ontology, RULES.keys() - {"rule_attribute"},
                                 values=[value]), {})

    def test_functional_and_inverse_functional_relationships(self) -> None:
        for kind, records, pair in (
                (FUNCTIONAL, [("a", "p", "b"), ("a", "p", "c")], ("b", "c")),
                (INVERSE_FUNCTIONAL, [("b", "p", "a"), ("c", "p", "a")], ("b", "c"))):
            found = explain(records, [("p", TYPE, kind)])
            self.assertEqual(set(found), {(pair[0], SAME, pair[1]), (pair[1], SAME, pair[0])})
            self.assertEqual(found[pair[0], SAME, pair[1]][1], records)

    def test_an_attribute_can_identify_a_record(self) -> None:
        values = [("a", "code", "007", "integer", ""), ("b", "code", "7", "integer", ""),
                  ("c", "code", "7", "", "")]
        found = explain([], [("code", TYPE, INVERSE_FUNCTIONAL)], values=values)
        self.assertEqual(set(found), {("a", SAME, "b"), ("b", SAME, "a")})

    def test_same_as_counts_both_ways_and_adds_up_without_copying_facts(self) -> None:
        records = [("a", SAME, "b"), ("b", SAME, "c"), ("a", "p", "x"), ("a", TYPE, "A")]
        found = explain(records, [])
        self.assertEqual(set(found), {(s, SAME, o) for s in "abc" for o in "abc" if s != o}
                         - set(records))

    def test_groups_of_records_that_are_the_same(self) -> None:
        # One group where all share a code, one with a gap, and one that two groups form later.
        values = [(f"a{i}", "code", "7", "", "") for i in range(40)]
        records = [("b1", SAME, "b2"), ("b3", SAME, "b2"), ("c1", SAME, "c2"), ("d1", SAME, "d2"),
                   ("c2", "p", "x"), ("d1", "q", "x")]
        own = [Rule("x1", ((0, "p", 1), (2, "q", 1)), (0, SAME, 2)),
               # A rule of one's own that looks like the built-in one still sees every group.
               Rule("x2", ((0, SAME, 1), (1, SAME, 2)), (0, "near", 2))]
        found = explain(records, [("code", TYPE, INVERSE_FUNCTIONAL)], RULES, values, own)
        for group in ([f"a{i}" for i in range(40)], ["b1", "b2", "b3"], ["c1", "c2", "d1", "d2"]):
            for one in group:
                self.assertEqual({fact[2] for fact in [*found, *records]
                                  if fact[:2] == (one, SAME)}, set(group) - {one})
                self.assertEqual({fact[2] for fact in found if fact[:2] == (one, "near")},
                                 set(group))

    def test_a_rule_that_is_off_concludes_nothing(self) -> None:
        ontology = [("p", INVERSE, "q"), ("p", TYPE, TRANSITIVE), ("p", TYPE, FUNCTIONAL)]
        records = [("a", "p", "b"), ("b", "p", "c"), ("a", "p", "d"), ("a", SAME, "b")]
        self.assertEqual(explain(records, ontology, {"rule_symmetric"}), {})


class ProofTests(unittest.TestCase):
    ontology = [("in", TYPE, TRANSITIVE), ("in", INVERSE, "holds"), ("holds", DOMAIN, "Box"),
                ("Box", SUBCLASS, "Thing"), ("near", TYPE, SYMMETRIC), ("lies", SUBPROPERTY, "in"),
                ("up", CHAIN, "in"), ("up", RANGE, "Top"), ("Top", EQUIVALENT_CLASS, "Peak")]

    def test_a_conclusion_can_rest_on_others(self) -> None:
        found = explain([("a", "lies", "b")], self.ontology)
        self.assertEqual(found["a", "in", "b"][0], "rule_subproperty")
        self.assertEqual(found["b", "holds", "a"],
                         ("rule_inverse", [("a", "in", "b")], [("in", INVERSE, "holds")]))
        self.assertEqual(found["b", TYPE, "Thing"], (
            "rule_domain", [("b", "holds", "a")], self.ontology[2:4]))

    def test_a_chain_leads_on_too_once_other_rules_are_used(self) -> None:
        found = explain(row(2), self.ontology)
        self.assertEqual(found["n02", TYPE, "Peak"][1], [("n00", "up", "n02")])
        self.assertNotIn(("n02", TYPE, "Peak"), explain(row(2), self.ontology, {
            "rule_chain", "rule_range", "rule_subclass"}))

    def test_the_fewest_steps_win(self) -> None:
        # By the first rule c is reached in three steps, by the second in two with more facts.
        own = [Rule("x1", ((0, "p", 1), (1, "p", 2)), (0, "p", 2)),
               Rule("x2", ((0, "k", 1), (1, "k", 2), (2, "k", 3)), (0, "m", 3)),
               Rule("x3", ((0, "m", 1),), (0, "p", 1))]
        records = [("a", "p", "b1"), ("b1", "p", "b2"), ("b2", "p", "b3"), ("b3", "p", "c"),
                   ("a", "k", "k1"), ("k1", "k", "k2"), ("k2", "k", "c")]
        found = infer(records, [], (), own=own)
        self.assertEqual((found.conclusions["a", "p", "c"].rule,
                          found.conclusions["a", "p", "c"].steps), ("x3", 2))
        self.assertEqual(found.conclusions["a", "p", "b3"].steps, 2)
        check(found, records, [], [], own)

    def test_the_first_rule_wins_between_equally_many_steps(self) -> None:
        ontology = [("p", SUBPROPERTY, "q"), ("p", INVERSE, "r"), ("q", TYPE, SYMMETRIC)]
        found = explain([("a", "p", "b"), ("b", "r", "a"), ("b", "q", "a")], ontology)
        self.assertEqual(found["a", "q", "b"][0], "rule_subproperty")

    def test_new_rules_leave_one_step_explanations_alone(self) -> None:
        random = Random(3)
        records = [(f"r{random.randrange(9)}", random.choice(("in", "lies", "up", "near")),
                    f"r{random.randrange(9)}") for _ in range(25)]
        records = sorted(set(records))
        old = {"rule_subproperty", "rule_subclass", "rule_domain", "rule_range", "rule_chain"}
        before, after = (explain(records, self.ontology, rules) for rules in (old, RULES))
        self.assertTrue(before)
        for fact, proof in before.items():
            self.assertEqual(after[fact], proof)

    def test_the_order_of_the_input_never_matters(self) -> None:
        random = Random(1)
        records = [(f"r{random.randrange(8)}", random.choice(("in", "lies", "near", SAME)),
                    f"r{random.randrange(8)}") for _ in range(18)]
        records = sorted({fact for fact in records if fact[0] != fact[2]})
        ontology = list(self.ontology)
        expected = explain(records, ontology)
        for _ in range(5):
            random.shuffle(records)
            random.shuffle(ontology)
            self.assertEqual(explain(records, ontology), expected)


class LimitTests(unittest.TestCase):
    ontology = [("in", TYPE, TRANSITIVE)]

    def test_an_explanation_has_a_hundred_steps_at_most(self) -> None:
        records = [(f"n{i:03}", "in", f"n{i + 1:03}") for i in range(102)]
        found = infer(records, self.ontology, RULES)
        self.assertEqual(max(proof.steps for proof in found.conclusions.values()), 100)
        self.assertIn(("n000", "in", "n101"), found.conclusions)
        self.assertNotIn(("n000", "in", "n102"), found.conclusions)
        self.assertEqual(found.cut_short, {"n000"})
        self.assertEqual(infer(records[1:], self.ontology, RULES).cut_short, set())

    def test_too_many_conclusions_or_combinations_stop_it(self) -> None:
        with patch("release.derive.MOST_CONCLUSIONS", 50):
            with self.assertRaisesRegex(TooMany, "^more than 50 conclusions$") as raised:
                infer(row(20), self.ontology, RULES)
            self.assertEqual(raised.exception.rule, "rule_transitive")
        with patch("release.derive.MOST_TRIED", 50):
            with self.assertRaisesRegex(TooMany, "^more than 50 combinations"):
                infer(row(20), self.ontology, RULES)


class ContradictionTests(unittest.TestCase):
    def clashes(self, records: list[Fact], ontology: list[Fact], **more: object) -> dict:
        found = infer(records, ontology, RULES, **more)  # type: ignore[arg-type]
        check(found, records, ontology, more.get("values", ()), ())  # type: ignore[arg-type]
        self.assertFalse([fact for fact in found.conclusions if fact[2] == NOTHING])
        statements = [*records, *more.get("values", ()), *found.conclusions]  # type: ignore
        return {record: [statements[i] for i in proof.records]
                for record, proof in found.contradictions}

    def test_what_two_statements_rule_out(self) -> None:
        for ontology, wrong, fine in (
                ([("A", DISJOINT, "B")], [("x", TYPE, "A"), ("x", TYPE, "B")],
                 [("x", TYPE, "A"), ("y", TYPE, "B")]),
                ([("p", DISJOINT_PROPERTY, "q")], [("x", "p", "y"), ("x", "q", "y")],
                 [("x", "p", "y"), ("y", "q", "x")]),
                ([("p", TYPE, ASYMMETRIC)], [("x", "p", "y"), ("y", "p", "x")],
                 [("x", "p", "y"), ("y", "p", "z")]),
                ([("p", TYPE, IRREFLEXIVE)], [("x", "p", "x")], [("x", "p", "y")]),
                ([], [("x", SAME, "y"), ("x", DIFFERENT, "y")], [("x", DIFFERENT, "y")])):
            with self.subTest(ontology):
                self.assertEqual(self.clashes(wrong, ontology)["x"], wrong)
                self.assertEqual(self.clashes(fine, ontology), {})

    def test_conclusions_count_as_well(self) -> None:
        ontology = [("A", DISJOINT, "B"), ("p", RANGE, "B"), ("C", SUBCLASS, "A")]
        self.assertEqual(self.clashes([("x", TYPE, "C"), ("y", "p", "x")], ontology),
                         {"x": [("x", TYPE, "A"), ("x", TYPE, "B")]})

    def test_two_values_where_only_one_is_possible(self) -> None:
        ontology = [("size", TYPE, FUNCTIONAL)]
        values = [("x", "size", "3", "integer", ""), ("x", "size", "4", "integer", ""),
                  ("y", "size", "3", "integer", ""), ("y", "size", "3.0", "decimal", "")]
        self.assertEqual(self.clashes([], ontology, values=values), {"x": values[:2]})


class OwnRuleTests(unittest.TestCase):
    def test_comparisons_of_values_and_records(self) -> None:
        values = [("a", "size", "9", "integer", ""), ("b", "size", "10.5", "decimal", ""),
                  ("c", "size", "big", "", ""), ("a", "on", "2026-12-30", "date", ""),
                  ("b", "on", "2026-02-01", "date", "")]
        for tests, expected in (
                ([Test(">", 1, ("9.5", "decimal", ""))], {"b"}),
                ([Test(">=", 1, ("9", "integer", "")), Test("<", 1, ("1e1", "double", ""))], {"a"}),
                ([Test("=", 1, ("09.0", "decimal", ""))], {"a"}),
                ([Test("!=", 1, ("9", "integer", ""))], {"b", "c"}),
                ([Test("IN", 1, (("big", "", ""), ("9", "integer", "")))], {"a", "c"})):
            rule = Rule("x", ((0, "size", 1),), (0, TYPE, "Found"), tuple(tests))
            found = explain([], [], (), values, [rule])
            self.assertEqual({fact[0] for fact in found}, expected, tests)
        later = Rule("x", ((0, "on", 1), (2, "on", 3)), (0, "after", 2), (Test(">", 1, 3),))
        self.assertEqual(set(explain([], [], (), values, [later])), {("a", "after", "b")})

    def test_a_conclusion_never_names_a_record_from_elsewhere(self) -> None:
        rule = Rule("x", ((0, TYPE, "A"),), (0, "expresses", "marker"))
        records = [("a", TYPE, "A")]
        self.assertEqual(explain(records, [], (), own=[rule], described={"a"}), {})
        self.assertEqual(set(explain(records, [], (), own=[rule], described={"a", "marker"})),
                         {("a", "expresses", "marker")})

    def test_nothing_is_concluded_about_a_value(self) -> None:
        for then in ((2, "size", 1), (1, TYPE, "A"), (1, TYPE, NOTHING), (1, SAME, 2)):
            rule = Rule("x", ((0, "size", 1), (0, "near", 2)), then)
            found = infer([("a", "near", "b")], [], RULES, [("a", "size", "3", "", "")], [rule])
            self.assertEqual((found.conclusions, found.contradictions), ({}, []))

    def test_a_rule_without_conditions(self) -> None:
        rule = Rule("x", (), ("a", TYPE, "Listed"))
        self.assertEqual(explain([], [], (), own=[rule], described={"a"}),
                         {("a", TYPE, "Listed"): ("x", [], [])})
        self.assertEqual(explain([], [], (), own=[rule], described={"b"}), {})

    def test_patterns_that_share_nothing_meet_in_every_combination(self) -> None:
        rule = Rule("x", ((0, TYPE, "A"), (1, TYPE, "B")), (0, "with", 1))
        records = [("a", TYPE, "A"), ("b", TYPE, "A"), ("c", TYPE, "B")]
        self.assertEqual(set(explain(records, [], (), own=[rule])),
                         {("a", "with", "c"), ("b", "with", "c")})


if __name__ == "__main__":
    unittest.main()
