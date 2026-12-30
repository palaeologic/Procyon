"""Rules as text: what people write, what a release holds, and what is refused."""

import unittest

from release.errors import ReleaseError
from release.rules import Reader, measure, passes, text_of
from release.terms import OWL, RDF

T = "https://example.org/lab/terms#"
KINDS = {T + "Cell": "class", T + "Strong": "class", OWL + "sameAs": "relationship",
         **{T + name: "relationship" for name in ("secretes", "activates", "influences", "size")}}
HEAD = f"PREFIX lab: <{T}>\n"
MESSENGER = '''
RULE "Influences through a messenger"
"A cell that secretes a messenger influences every cell the messenger activates."
IF   { ?cell lab:secretes ?messenger . ?messenger lab:activates ?other }
THEN { ?cell lab:influences ?other }
'''


def rules(text: str) -> list:
    return Reader("own.rules", HEAD + text, KINDS).own_rules()


def simple(when: str, then: str = "?x a lab:Strong") -> str:
    return f'RULE "Name" "Sentence." IF {{ {when} }} THEN {{ {then} }}'


class OwnRuleTests(unittest.TestCase):
    def test_a_rule_with_its_words_and_its_canonical_form(self) -> None:
        rule, = rules(MESSENGER)
        self.assertEqual(rule.label, "Influences through a messenger")
        self.assertTrue(rule.sentence.startswith("A cell that secretes"))
        self.assertEqual(rule.origin, "own.rules line 3")
        self.assertEqual(text_of(rule.rule), (
            f"IF {{ ?x1 <{T}secretes> ?x2 . ?x2 <{T}activates> ?x3 }} "
            f"THEN {{ ?x1 <{T}influences> ?x3 }}"))
        self.assertRegex(rule.rule.key, r"^urn:procyon:rule:[0-9a-f]{64}$")

    def test_other_names_and_spacing_make_no_other_rule(self) -> None:
        again, = rules(f"""RULE "x" "y" # a comment
            IF{{?a <{T}secretes>?b.?b lab:activates ?c.}}THEN{{?a lab:influences ?c.}}""")
        self.assertEqual(again.rule, rules(MESSENGER)[0].rule)

    def test_values_comparisons_and_named_records_survive_as_text(self) -> None:
        rule, = rules(simple(
            '?x lab:size ?s . ?x lab:secretes <https://example.org/id/il2> . '
            '?y lab:size "two \\"words\\" \\\\ é"@EN-gb . FILTER(?s >= 1.5 && ?s != 2) '
            'FILTER(?s < "2026-01-01"^^<http://www.w3.org/2001/XMLSchema#date>) '
            'FILTER(?x IN (lab:a, lab:b)) FILTER(?x != ?y) . ?y lab:size true'))
        text = text_of(rule.rule)
        self.assertIn('"two \\"words\\" \\\\ é"@en-gb', text)
        self.assertIn(f"FILTER(?x1 IN (<{T}a>, <{T}b>))", text)
        self.assertEqual(Reader("text", text).one_rule(), rule.rule._replace(key=""))

    def test_two_variables_that_have_to_be_equal_are_one(self) -> None:
        for when, then in (
                ("?x lab:size ?a . ?y lab:size ?b . FILTER(?b = ?a)", "?x lab:influences ?y"),
                ("?x lab:size ?a . ?z lab:size ?a . FILTER(?y = ?z) . ?y lab:size ?c . "
                 "FILTER(?a = ?c && ?a = ?a)", "?x lab:influences ?z")):
            rule, = rules(simple(when, then))
            self.assertEqual(text_of(rule.rule), (
                f"IF {{ ?x1 <{T}size> ?x2 . ?x3 <{T}size> ?x2 }} "
                f"THEN {{ ?x1 <{T}influences> ?x3 }}"))
        rule, = rules(simple("?x lab:size ?a . FILTER(?a = 5)"))
        self.assertIn("FILTER(?x2 = ", text_of(rule.rule))

    def test_the_type_can_be_written_out(self) -> None:
        one, = rules(simple(f"?x <{RDF}type> lab:Cell", f"?x <{RDF}type> lab:Strong"))
        self.assertEqual(one.rule, rules(simple("?x a lab:Cell"))[0].rule)

    def test_tabs_and_spaces_in_a_name_dont_matter(self) -> None:
        rule, = rules(simple('?x lab:size "a\tb"').replace("Name", "The\t name "))
        self.assertEqual((rule.label, rule.rule.when[0][2][0]), ("The name", "a\tb"))

    def test_nothing_is_a_class_that_only_rules_can_name(self) -> None:
        rule, = rules(simple("?x lab:activates ?x", f"?x a <{OWL}Nothing>"))
        self.assertEqual(rule.rule.then, (0, RDF + "type", OWL + "Nothing"))

    def test_mistakes_are_named_with_their_line_and_never_quoted(self) -> None:
        for text, message in (
                ('RULE "canary', "line 2: a text that doesn't end on its line"),
                ("RULE ~canary", "line 2: something that isn't part of a rule"),
                ("canary", "line 2: expected RULE"),
                ('RULE "canary"\nIF', "line 3: expected a sentence in quotes that explains"),
                ('RULE " " "canary"', "line 2: expected the name of the rule in quotes"),
                (f'RULE "canary {"x" * 4096}" "b"', "line 2: text longer than 4,096 characters"),
                ('RULE "a" "b \\q" IF', "line 2: a backslash in quotes that doesn't belong there"),
                (simple("?x canary:p ?y"), "a prefix that no PREFIX line explains"),
                (simple("?x lab:canary ?y"), "a relationship that the ontology doesn't declare"),
                (simple("?x a lab:canary"), "a class that the ontology doesn't declare"),
                (simple("?x a lab:secretes"), "a class that the ontology doesn't declare"),
                (simple("?x ?canary ?y"), "a variable where the name of a relationship belongs"),
                (simple("?x lab:secretes lab:Cell"), "a class or relationship where a record"),
                (simple("lab:Cell lab:secretes ?x"), "something else where a record belongs"),
                (simple('"canary" lab:secretes ?x'), "something else where a record belongs"),
                (simple("?x a lab:Cell", "?canary a lab:Cell"), "a variable in THEN that isn't"),
                (simple("?x a lab:Cell", "?x a ?canary"), "a conclusion without the name of its"),
                (simple("?x a lab:Cell", '?x lab:size "canary"'), "a conclusion that is an attri"),
                (simple("?x a ?c", "?x lab:influences ?c"), "a class where a record belongs"),
                (simple("?x a ?c", "?c a lab:Strong"), "a class where a record belongs"),
                (simple("?x a lab:Cell . FILTER(?canary > 1)"), "a variable in FILTER that is in"),
                (simple("?x lab:size ?s . FILTER(?s > \"canary\")"), "a comparison by size with"),
                (simple("?x lab:size ?s . FILTER(1 < ?s)"), "doesn't start with a variable"),
                (simple("?x lab:size ?s . FILTER(?s || 1)"), "something that isn't part of a rule"),
                (simple("?x lab:size ?s . FILTER(?s canary 1)"), "expected one of = != < <= > >="),
                (simple("?x lab:size 5^^<https://example.org/canary>"), "expected an address"),
                (simple('?x lab:size "5"^^<https://example.org/canary>'), "a datatype that isn't"),
                (simple("NOT EXISTS { ?x lab:size 5 }"), "expected an address or a name with a"),
                (simple("?x lab:secretes <urn:procyon:canary>"), "reserved for Procyon"),
                (simple("", "<https://example.org/canary> a lab:Cell"), "a rule without a pattern"),
                (MESSENGER + simple("?x a lab:Cell") + "\n" + simple("?x lab:size 5"),
                 "line 8: a rule with the name or the content of an earlier one"),
                (MESSENGER + MESSENGER.replace("Influences through", "Canary"),
                 "a rule with the name or the content of an earlier one")):
            with self.subTest(text):
                with self.assertRaisesRegex(ReleaseError, r"^own\.rules line \d+: ") as raised:
                    rules(text)
                self.assertIn(message, str(raised.exception))
                self.assertNotIn("canary", str(raised.exception).lower())


class ValueTests(unittest.TestCase):
    def test_what_values_stand_for(self) -> None:
        for one, other in ((("7", "integer", ""), ("7.00", "decimal", "")),
                           (("1e2", "double", ""), ("100", "int", "")),
                           (("1", "boolean", ""), ("true", "boolean", "")),
                           (("a", "", "EN"), ("a", "", "en")),
                           (("2026-01-01T12:00:00Z", "dateTime", ""),
                            ("2026-01-01T13:00:00.0+01:00", "dateTime", ""))):
            self.assertEqual(measure(one), measure(other))
        for one, other in ((("7", "integer", ""), ("7", "", "")), (("a", "", "en"), ("a", "", "")),
                           (("NaN", "double", ""), ("0", "double", "")),
                           (("2026-01-01T12:00:00Z", "dateTime", ""),
                            ("2026-01-01T12:00:00", "dateTime", ""))):
            self.assertNotEqual(measure(one), measure(other))

    def test_sizes(self) -> None:
        def less(one: tuple, other: tuple) -> bool:
            return passes("<", measure(one), measure(other))

        self.assertTrue(less(("9", "integer", ""), ("10", "integer", "")))
        self.assertTrue(less(("-INF", "double", ""), ("0", "integer", "")))
        self.assertTrue(less(("2026-01-01T00:00:00.25Z", "dateTime", ""),
                             ("2026-01-01T00:00:00.5Z", "dateTime", "")))
        for one, other in ((("a", "", ""), ("b", "", "")), (("9", "", ""), ("10", "integer", "")),
                           (("nine", "integer", ""), ("10", "integer", "")),
                           (("2026-01-01", "date", ""), ("2026-01-02T00:00:00Z", "dateTime", ""))):
            self.assertFalse(less(one, other) or less(other, one))
        self.assertFalse(passes("<", "record1", "record2"))


if __name__ == "__main__":
    unittest.main()
