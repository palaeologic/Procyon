"""Each OWL construct: what follows, what doesn't, which statements show it, and what is counted."""

from collections.abc import Collection
import unittest

import pyoxigraph

from release import owl
from release.ontology import Ontology, read_ontology
from release.reasoner import Inference, infer
from release.rules import text_of
from release.terms import SWITCHES, Names
from release.tests.proofs import check
from release.tests.support import PREFIXES

T = "https://example.org/t/"
EVERYTHING = [rule for rules in SWITCHES.values() for rule in rules]
WORDS = "@prefix swrl: <http://www.w3.org/2003/11/swrl#> .\n" + "".join(
    f':{name} a owl:Class ; rdfs:label "{name}" .\n' for name in "ABCD") + "".join(
    f':{name} a owl:ObjectProperty ; rdfs:label "{name}" .\n' for name in "pqr") + """
:size a owl:DatatypeProperty ; rdfs:label "Size" ; rdfs:range xsd:integer .
:code a owl:DatatypeProperty ; rdfs:label "Code" .
"""


class OwlCase(unittest.TestCase):
    def ontology(self, turtle: str, rules: Collection[str] = EVERYTHING) -> Ontology:
        triples = [quad.triple for quad in pyoxigraph.parse(
            (PREFIXES + WORDS + turtle).encode(), pyoxigraph.RdfFormat.TURTLE)]
        return read_ontology("words", triples, Names({T: ""}), rules)

    def infer(self, turtle: str, records: str, values: str = "",
              rules: Collection[str] = EVERYTHING) -> tuple[Inference, list, Ontology]:
        """Records are written as "a p b, a is A", values as "a size 3"."""
        ontology = self.ontology(turtle, rules)
        facts = sorted({(s, {"is": "rdf_type", "same": "owl_sameAs", "not": "owl_differentFrom"}
                         .get(p, p), o) for s, p, o in map(str.split, _parts(records))})
        texts = [(s, p, o, "integer" if o.isdigit() else "", "")
                 for s, p, o in map(str.split, _parts(values))]
        described = {term for fact in facts for term in fact} | {text[0] for text in texts}
        found = infer(facts, ontology.content.facts, ontology.rules, texts, ontology.own_rules,
                      described)
        check(found, facts, ontology.content.facts, texts, ontology.own_rules)
        return found, [*facts, *texts, *found.conclusions], ontology

    def follows(self, turtle: str, records: str, expected: str, values: str = "") -> None:
        """Exactly these conclusions, each written like a record."""
        found, *_ = self.infer(turtle, records, values)
        self.assertEqual(
            {" ".join(fact).replace("rdf_type", "is").replace("owl_sameAs", "same")
             for fact in found.conclusions}, set(_parts(expected)), turtle)
        self.assertEqual(found.contradictions, [], turtle)

    def clash(self, turtle: str, records: str, expected: str, values: str = "") -> None:
        """The records with a contradiction, and none in what isn't expected."""
        found, *_ = self.infer(turtle, records, values)
        self.assertEqual({record for record, _ in found.contradictions}, set(expected.split()),
                         turtle)

    def sentences(self, turtle: str) -> set[tuple[str, str]]:
        return {(rule.label, rule.sentence)
                for rule in self.ontology(turtle).content.rules.values()}


def _parts(text: str) -> list[str]:
    return [part.strip() for part in text.split(",") if part.strip()]


def some(link: str, kind: str, name: str = "someValuesFrom") -> str:
    return f"[ a owl:Restriction ; owl:onProperty {link} ; owl:{name} {kind} ]"


class ClassTests(OwlCase):
    def test_an_intersection_defines_a_class_in_both_directions(self) -> None:
        turtle = f":A owl:equivalentClass [ owl:intersectionOf ( :B {some(':p', ':C')} ) ] ."
        self.follows(turtle, "x is B, x p y, y is C, z is B, z p x", "x is A")
        self.follows(turtle, "x is A, x p y", "x is B")
        found, statements, ontology = self.infer(turtle, "x is B, x p y, y is C")
        proof = found.conclusions["x", "rdf_type", "A"]
        self.assertEqual([statements[i] for i in proof.records], [
            ("x", "rdf_type", "B"), ("x", "p", "y"), ("y", "rdf_type", "C")])
        self.assertEqual(proof.ontology, ())
        # The part that only names a broader class is an ordinary statement.
        self.assertIn(("A", "rdfs_subClassOf", "B"), ontology.content.facts)
        self.assertEqual(self.sentences(turtle), {
            ("Definition of A", "Whatever is a B and p a C is an A.")})

    def test_a_union_covers_its_members_but_never_picks_one(self) -> None:
        turtle = f":A owl:equivalentClass [ owl:unionOf ( :B :C {some(':p', 'owl:Thing')} ) ] ."
        self.follows(turtle, "x is B, y is C, z p x, w is A", "x is A, y is A, z is A")
        self.assertEqual(self.ontology(turtle).unused, {owl.EITHER: 1})

    def test_values(self) -> None:
        turtle = f":A owl:equivalentClass {some(':p', ':v', 'hasValue')} ."
        self.follows(turtle, "x p v, y is A, z p y", "x is A, y p v")
        self.assertEqual(self.sentences(turtle), {
            ("Definition of A", "Whatever p v is an A."),
            ("Definition of A", "Whatever is an A p v.")})
        turtle = f':A owl:equivalentClass {some(":code", chr(34) + "7" + chr(34), "hasValue")} .'
        found, *_ = self.infer(turtle, "y is A", "x code seven, z size 7")
        self.assertEqual(set(found.conclusions), set())
        self.assertEqual(self.ontology(turtle).unused, {owl.ATTRIBUTES: 1})

    def test_only_and_what_follows_for_the_other_end(self) -> None:
        turtle = f":A rdfs:subClassOf {some(':p', ':B', 'allValuesFrom')} ."
        self.follows(turtle, "x is A, x p y, z p w", "y is B")
        self.assertEqual(self.sentences(turtle), {
            ("Definition of A", "If A is an A and A p B, then B is a B.")})
        turtle = f"{some(':p', ':B', 'allValuesFrom')} rdfs:subClassOf :A ."
        self.follows(turtle, "x p y, y is B", "")
        self.assertEqual(self.ontology(turtle).unused, {owl.MISSING: 1})

    def test_a_list_of_records(self) -> None:
        turtle = ":A owl:equivalentClass [ owl:oneOf ( :v :w ) ] ."
        self.follows(turtle, "v p x, y p w", "v is A, w is A")
        self.assertEqual(self.ontology(turtle).unused, {owl.EITHER: 1})
        self.follows(f":A owl:equivalentClass {some(':p', '[ owl:oneOf ( :v :w ) ]')} .",
                     "x p v, y p w, z p y", "x is A, y is A")
        self.follows(":A owl:equivalentClass [ owl:intersectionOf ( :B [ owl:oneOf ( :v ) ] ) ] .",
                     "v is B, w is B", "v is A")
        self.follows(":A rdfs:subClassOf [ owl:oneOf ( :v ) ] .", "x is A, v p x",
                     "x same v, v same x")

    def test_expressions_inside_expressions(self) -> None:
        inner = f"[ owl:intersectionOf ( :B {some(':q', '[ owl:unionOf ( :C :D ) ]')} ) ]"
        self.follows(f"{some(':p', inner)} rdfs:subClassOf :A .",
                     "x p y, y is B, y q z, z is D, x p w, w is B", "x is A")
        inner = some(":q", ":B", "allValuesFrom")
        self.follows(f":A rdfs:subClassOf {some(':p', inner, 'allValuesFrom')} .",
                     "x is A, x p y, y q z, x q w", "z is B")

    def test_what_exists_without_a_name_is_only_counted(self) -> None:
        turtle = f":A rdfs:subClassOf {some(':p', ':B')}, {some(':p', '2', 'minCardinality')} ."
        self.follows(turtle, "x is A", "")
        self.assertEqual(self.ontology(turtle).unused, {owl.EXISTS: 2})

    def test_at_least_one_is_the_same_as_some(self) -> None:
        one = "[ owl:onProperty :p ; owl:minQualifiedCardinality 1 ; owl:onClass :B ]"
        self.follows(f"{one} rdfs:subClassOf :A .", "x p y, y is B, z p x", "x is A")
        turtle = f"{some(':p', '2', 'minCardinality')} rdfs:subClassOf :A ."
        self.follows(turtle, "x p y, x p z", "")
        self.assertEqual(self.ontology(turtle).unused, {owl.NUMBERED: 1})

    def test_a_link_to_itself(self) -> None:
        own = "[ owl:onProperty :p ; owl:hasSelf true ]"
        self.follows(f":A owl:equivalentClass {own} .", "x p x, y p x, z is A", "x is A, z p z")

    def test_an_expression_right_on_a_named_class(self) -> None:
        self.follows(":A owl:unionOf ( :B :C ) .", "x is B, y is D", "x is A")
        self.follows(f":A owl:intersectionOf ( :B {some(':p', ':v', 'hasValue')} ) .",
                     "x is B, x p v, y is A", "x is A, y is B, y p v")

    def test_ends_of_a_relationship(self) -> None:
        both = "[ owl:intersectionOf ( :A :B ) ]"
        self.follows(f":p rdfs:domain {both} ; rdfs:range {some(':q', ':v', 'hasValue')} .",
                     "x p y, v r x", "x is A, x is B, y q v")
        self.assertEqual(self.ontology(":p rdfs:domain [ owl:unionOf ( :A :B ) ] .").unused,
                         {owl.EITHER: 1})

    def test_ranges_of_values(self) -> None:
        adult = ("[ a rdfs:Datatype ; owl:onDatatype xsd:integer ; owl:withRestrictions "
                 "( [ xsd:minInclusive 18 ] [ xsd:maxExclusive 65 ] ) ]")
        turtle = f":A owl:equivalentClass {some(':size', adult)} ."
        found, *_ = self.infer(turtle, "w p w", "x size 18, y size 65, z size 17, x code 20")
        self.assertEqual(set(found.conclusions), {("x", "rdf_type", "A")})
        self.assertIn(("Definition of A", "Whatever has Size of 18 or more and below 65 is an A."),
                      self.sentences(turtle))
        found, *_ = self.infer(f"{some(':size', 'xsd:integer')} rdfs:subClassOf :A .", "w p w",
                               "x size 1, x code 1, y code 1")
        self.assertEqual(set(found.conclusions), {("x", "rdf_type", "A")})
        for unfit in ("xsd:decimal", "[ owl:onDatatype xsd:string ; owl:withRestrictions "
                                     "( [ xsd:pattern \"a\" ] ) ]"):
            self.assertEqual(self.ontology(
                f"{some(':size', unfit)} rdfs:subClassOf :A .").unused, {owl.RANGES: 1})

    def test_an_expression_that_contains_itself(self) -> None:
        turtle = "_:a owl:intersectionOf ( :B _:a ) . _:a rdfs:subClassOf :A ."
        self.assertEqual(self.ontology(turtle).unused, {owl.OTHER: 1})

    def test_too_many_alternatives(self) -> None:
        either = "[ owl:unionOf ( :A :B :C ) ]"
        turtle = f"[ owl:intersectionOf ( {' '.join([either] * 5)} ) ] rdfs:subClassOf :D ."
        self.assertEqual(self.ontology(turtle).unused, {owl.WAYS: 1})


class RelationshipTests(OwlCase):
    def test_a_chain_of_different_links(self) -> None:
        turtle = ":r owl:propertyChainAxiom ( :p [ owl:inverseOf :q ] ) ."
        self.follows(turtle, "x p y, z q y, y q w", "x r z")
        self.assertEqual(self.sentences(turtle), {
            ("Definition of r", "If A p B and C q B, then A r C.")})
        found, statements, _ = self.infer(turtle, "x p y, z q y")
        self.assertEqual([statements[i] for i in found.conclusions["x", "r", "z"].records],
                         [("x", "p", "y"), ("z", "q", "y")])
        ontology = self.ontology(":r owl:propertyChainAxiom ( :p ) .")
        self.assertEqual((ontology.own_rules, [fact for fact in ontology.content.facts
                                               if fact[1] == "rdfs_subPropertyOf"]),
                         ([], [("p", "rdfs_subPropertyOf", "r")]))

    def test_a_relationship_turned_around(self) -> None:
        self.follows(":p rdfs:subPropertyOf [ owl:inverseOf :q ] .", "x p y, z q x", "y q x")
        self.follows(":p owl:equivalentProperty [ owl:inverseOf :q ] .", "x p y, z q w",
                     "y q x, w p z")
        self.follows(f"{some('[ owl:inverseOf :p ]', ':B')} rdfs:subClassOf :A .",
                     "x p y, x is B, z p x", "y is A")

    def test_reflexive_relationships_would_link_everything_to_itself(self) -> None:
        turtle = ":p a owl:ReflexiveProperty ."
        self.follows(turtle, "x q y", "")
        self.assertEqual(self.ontology(turtle).unused, {owl.REFLEXIVE: 1})

    def test_the_class_of_whoever_has_an_attribute(self) -> None:
        self.follows(":size rdfs:domain :A .", "y p x", "x is A", "x size 3")
        self.follows(":code rdfs:domain [ owl:intersectionOf ( :A :B ) ] .", "y p x",
                     "x is A, x is B", "x code seven")


class SameTests(OwlCase):
    def test_a_key(self) -> None:
        turtle = ":A owl:hasKey ( :p :size ) ."
        self.follows(turtle, "x is A, x p v, y is A, y p v, z is A, z p v, w p v",
                     "x same y, y same x", "x size 7, y size 07, z size 8, w size 7")
        self.assertEqual(self.sentences(turtle), {
            ("Key of A records", "Two A records with the same “p” and “Size” are the same.")})
        self.follows("owl:Thing owl:hasKey ( :p ) .", "x p v, y p v", "x same y, y same x")

    def test_one_at_most(self) -> None:
        turtle = f":A rdfs:subClassOf {some(':p', '1', 'maxCardinality')} ."
        self.follows(turtle, "x is A, x p y, x p z, w p y, w p x", "y same z, z same y")
        qualified = "[ owl:onProperty :p ; owl:maxQualifiedCardinality 1 ; owl:onClass :B ]"
        self.follows(f":A rdfs:subClassOf {qualified} .",
                     "x is A, x p y, x p z, x p w, y is B, z is B", "y same z, z same y")
        exactly = f":A rdfs:subClassOf {some(':p', '1', 'cardinality')} ."
        self.follows(exactly, "x is A, x p y, x p z", "y same z, z same y")
        self.assertEqual(self.ontology(exactly).unused, {owl.EXISTS: 1})
        self.assertEqual(self.ontology(
            f":A rdfs:subClassOf {some(':p', '3', 'maxCardinality')} .").unused, {owl.NUMBERED: 1})

    def test_one_value_at_most(self) -> None:
        turtle = f":A rdfs:subClassOf {some(':size', '1', 'maxCardinality')} ."
        self.clash(turtle, "x is A, y is A, z p x", "x",
                   "x size 1, x size 2, y size 1, y size 01, z size 1, z size 2")


class ContradictionTests(OwlCase):
    def test_separate_classes(self) -> None:
        turtle = "[] a owl:AllDisjointClasses ; owl:members ( :A :B :C ) ."
        self.clash(turtle, "x is A, x is C, y is B, y is D", "x")
        self.assertEqual(self.sentences(turtle), {
            ("Separate classes", "Nothing is more than one of these: A, B and C.")})
        self.clash(f":A owl:disjointWith {some(':p', ':B')} .", "x is A, x p y, y is B, z p y", "x")
        found, _, ontology = self.infer(
            "[] a owl:AllDisjointClasses ; owl:members ( :A :B ) .", "x is A, x is B")
        self.assertEqual(len(found.contradictions), 1)
        self.assertIn(("A", "owl_disjointWith", "B"), ontology.content.facts)

    def test_a_class_made_of_separate_parts(self) -> None:
        turtle = ":A owl:disjointUnionOf ( :B :C :D ) ."
        self.follows(turtle, "x is B, y is A", "x is A")
        self.clash(turtle, "x is B, x is C, y is D", "x")

    def test_what_a_class_rules_out(self) -> None:
        self.clash(":A rdfs:subClassOf [ owl:complementOf :B ] .", "x is A, x is B, y is A", "x")
        turtle = f":A rdfs:subClassOf {some(':p', '0', 'maxCardinality')} ."
        self.clash(turtle, "x is A, x p y, z p y", "x")
        self.assertEqual(self.sentences(turtle),
                         {("Definition of A", "Nothing is an A and p something.")})
        # The note belongs to the record that the definition is about, not to its neighbour.
        never = some(":p", "[ owl:complementOf :B ]", "allValuesFrom")
        self.clash(f":A rdfs:subClassOf {never} .", "x is A, x p y, y is B", "x")
        self.clash(":A rdfs:subClassOf owl:Nothing .", "x is A, y is B", "x")

    def test_statements_about_records(self) -> None:
        self.clash(":x owl:differentFrom :y .", "x same y, x p y", "x y")
        turtle = "[] a owl:AllDifferent ; owl:distinctMembers ( :x :y :z ) ."
        self.clash(turtle, "x same z, y p z", "x z")
        self.assertEqual(self.sentences(turtle),
                         {("Different records", "These are all different: x, y and z.")})
        turtle = """[] a owl:NegativePropertyAssertion ; owl:sourceIndividual :x ;
            owl:assertionProperty :p ; owl:targetIndividual :y ."""
        self.clash(turtle, "x p y, y p x", "x")
        self.assertEqual(self.sentences(turtle), {("Ruled out", "It can't be that x p y.")})
        self.clash(turtle.replace("targetIndividual :y", "targetValue 3").replace(":p", ":size"),
                   "y p x", "x", "x size 3, y size 3")

    def test_attributes_can_exclude_each_other_but_are_never_concluded(self) -> None:
        words = ':old a owl:DatatypeProperty ; rdfs:label "Old size" .'
        self.clash(words + ":size owl:propertyDisjointWith :old .", "y p x, z p x", "x",
                   "x size 3, x old 03, y size 3, y old 4, z size 3")
        self.follows(words + ":size rdfs:subPropertyOf :old ; owl:equivalentProperty :code .",
                     "x p x", "", "x size 3")

    def test_separate_relationships(self) -> None:
        self.clash("[] a owl:AllDisjointProperties ; owl:members ( :p :q :r ) .",
                   "x p y, x r y, y q x", "x")
        self.clash(":p owl:propertyDisjointWith [ owl:inverseOf :q ] .", "x p y, y q x", "x")


class SwrlTests(OwlCase):
    rule = """:x a swrl:Variable . :y a swrl:Variable . :s a swrl:Variable .
        [] a swrl:Imp ; %s
            swrl:body ( %s ) ; swrl:head ( %s ) ."""
    known = "[ a swrl:ClassAtom ; swrl:classPredicate :A ; swrl:argument1 :x ]"
    linked = ("[ a swrl:IndividualPropertyAtom ; swrl:propertyPredicate :p ; "
              "swrl:argument1 :x ; swrl:argument2 :y ]")
    found = "[ a swrl:ClassAtom ; swrl:classPredicate :B ; swrl:argument1 :y ]"

    def test_classes_and_links(self) -> None:
        turtle = self.rule % ("", self.known + self.linked,
                              self.found + self.linked.replace(" :p", " :q"))
        self.follows(turtle, "a is A, a p b, c p d", "b is B, a q b")
        self.assertEqual(self.sentences(turtle), {
            ("Rule for B", "If A is an A and A p B, then B is a B."),
            ("Rule for q", "If A is an A and A p B, then A q B.")})
        turtle = self.rule % ('rdfs:label "S1" ; rdfs:comment "As the author says." ;',
                              self.known + self.linked, self.found)
        self.assertEqual(self.sentences(turtle), {
            ("S1", "As the author says. If A is an A and A p B, then B is a B.")})
        turtle = turtle.replace("says.", "says")
        self.assertIn("says. If A", self.sentences(turtle).pop()[1])

    def test_comparisons(self) -> None:
        size = ("[ a swrl:DatavaluedPropertyAtom ; swrl:propertyPredicate :size ; "
                "swrl:argument1 :x ; swrl:argument2 :s ]")
        above = ("[ a swrl:BuiltinAtom ; swrl:builtin <http://www.w3.org/2003/11/swrlb#%s> ; "
                 "swrl:arguments ( :s 100 ) ]")
        self.follows(self.rule % ("", size + above % "greaterThan", self.known), "w p w", "x is A",
                     "x size 101, y size 100")
        turtle = self.rule % ("", size + above % "startsWith", self.known)
        self.assertEqual(self.ontology(turtle).unused, {owl.SWRL_PARTS: 1})
        turtle = self.rule % ("", self.known, size.replace(" :s ", " 5 "))
        self.assertEqual(self.ontology(turtle).unused, {owl.ATTRIBUTES: 1})

    def test_same_and_different(self) -> None:
        pair = "[ a swrl:%sAtom ; swrl:argument1 :x ; swrl:argument2 :y ]"
        self.follows(self.rule % ("", self.known + self.found, pair % "SameIndividual"),
                     "a is A, b is B", "a same b, b same a")
        self.follows(self.rule % ("", self.known + pair % "SameIndividual", self.found),
                     "a is A, b is D, a same b, b same a, c is A", "a is B, b is B, c is B")
        turtle = self.rule % ("", self.known + self.known.replace(":A", ":C").replace(":x", ":y")
                              + pair % "SameIndividual", self.linked)
        self.assertIn(("Rule for p", "If A is an A and A is a C, then A p A."),
                      self.sentences(turtle))
        both = self.known + self.known.replace(":x", ":y") + pair % "DifferentIndividuals"
        self.follows(self.rule % ("", both, self.linked), "a is A, b is A, c is A, a not b",
                     "a p b, b p a")
        turtle = self.rule % ("", both, self.linked) + (
            "[] a owl:AllDifferent ; owl:members ( :a :b ) .")
        self.follows(turtle, "a is A, b is A, c is A", "a p b, b p a")

    def test_a_disabled_rule(self) -> None:
        turtle = self.rule % (f'<{owl.ENABLED}> false ;', self.known, self.found)
        self.assertEqual(self.ontology(turtle).unused, {owl.SWRL_OFF: 1})


class CountTests(OwlCase):
    turtle = f"""
        :A owl:equivalentClass [ a owl:Class ; owl:intersectionOf ( :B {some(':p', ':C')} ) ] .
        :A rdfs:subClassOf {some(':q', ':C')} ; rdfs:seeAlso :B .
        :B rdfs:subClassOf :Elsewhere, {some(':p', ':Elsewhere')} .
    """

    def test_statements_without_effect(self) -> None:
        ontology = self.ontology(self.turtle)
        # Two unfit restrictions of four statements each, a hint, and a class from elsewhere.
        self.assertEqual(ontology.left_out, 2 * 4 + 2)
        # That each A has a C is no news, since only what has one is an A by definition.
        self.assertEqual(ontology.unused, {owl.EXISTS: 2})

    def test_a_switch_that_is_off_leaves_out_all_of_it(self) -> None:
        ontology = self.ontology(self.turtle, ["rule_subclass"])
        self.assertEqual((ontology.own_rules, ontology.content.rules), ([], {}))
        self.assertEqual(ontology.unused, {owl.SWITCHED_OFF: 4})
        self.assertNotIn(("A", "rdfs_subClassOf", "B"), ontology.content.facts)

    def test_terms_that_are_not_declared(self) -> None:
        turtle = f"{some(':elsewhere', ':B')} rdfs:subClassOf :A ."
        self.assertEqual(self.ontology(turtle).unused, {owl.UNKNOWN: 1})

    def test_two_axioms_that_say_the_same_become_one_rule(self) -> None:
        turtle = (f"{some(':p', ':B')} rdfs:subClassOf :A . "
                  f":A owl:equivalentClass {some(':p', ':B')} .")
        rules = self.ontology(turtle).content.rules
        self.assertEqual([text_of(written.rule) for written in rules.values()], [
            f"IF {{ ?x1 <{T}p> ?x2 . ?x2 a <{T}B> }} THEN {{ ?x1 a <{T}A> }}"])


if __name__ == "__main__":
    unittest.main()
