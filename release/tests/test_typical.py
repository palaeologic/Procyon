"""What holds for every member of a class counts, although nobody knows what it is linked to."""

from random import Random
import unittest
from unittest.mock import patch

import pyoxigraph
from rdflib import OWL, RDF, RDFS, BNode, Graph, URIRef
from rdflib.collection import Collection

from release.ontology import Ontology, read_ontology
from release.owl import EXISTS, WAYS, Certain
from release.reasoner import Inference, infer
from release.terms import SWITCHES, TYPE, Names
from release.tests.proofs import check
from release.tests.support import PREFIXES

T = "https://example.org/t/"
RULES = [rule for rules in SWITCHES.values() for rule in rules]


def words(classes: str, links: str) -> str:
    return PREFIXES + "".join(
        f':{name} a owl:Class ; rdfs:label "{name}" .\n' for name in classes.split()) + "".join(
        f':{name} a owl:ObjectProperty ; rdfs:label "{name}" .\n' for name in links.split())


def some(link: str, kind: str) -> str:
    return f"[ owl:onProperty {link} ; owl:someValuesFrom {kind} ]"


def both(*parts: str) -> str:
    return f"[ owl:intersectionOf ( {' '.join(parts)} ) ]"


def read(turtle: str) -> Ontology:
    return read_ontology("words", [quad.triple for quad in pyoxigraph.parse(
        turtle.encode(), pyoxigraph.RdfFormat.TURTLE)], Names({T: ""}), RULES)


def reason(ontology: Ontology, facts: list[tuple[str, str, str]]) -> Inference:
    found = infer(facts, ontology.content.facts, ontology.rules, (), ontology.own_rules)
    check(found, facts, ontology.content.facts, (), ontology.own_rules)
    return found


class PizzaTests(unittest.TestCase):
    """The best known example of all."""

    WORDS = words("Food Pizza Margherita Marinara Topping Cheese Mozzarella Tomato Cheesy Dairy "
                  "Icecream Vegan", "contains") + """
        :topping a owl:ObjectProperty ; rdfs:label "has topping" .
        :Pizza rdfs:subClassOf :Food . :Mozzarella rdfs:subClassOf :Cheese .
        :Cheese rdfs:subClassOf :Topping . :topping rdfs:subPropertyOf :contains .
        :Cheesy owl:equivalentClass %s .
        :Margherita rdfs:subClassOf :Pizza , %s . :Marinara rdfs:subClassOf :Pizza , %s .
    """ % (both(":Pizza", some(":topping", ":Cheese")), some(":topping", ":Mozzarella"),
           some(":topping", ":Tomato"))

    def types(self, turtle: str, *facts: tuple[str, str, str]) -> set[str]:
        """The classes that follow for x."""
        found = reason(read(self.WORDS + turtle), list(facts))
        self.clashes = found.contradictions
        return {target for subject, predicate, target in found.conclusions
                if (subject, predicate) == ("x", TYPE)}

    def sentences(self, turtle: str) -> set[str]:
        return {one.sentence for one in read(self.WORDS + turtle).content.rules.values()}

    def test_what_a_class_always_has_meets_a_definition(self) -> None:
        self.assertEqual(self.types("", ("x", TYPE, "Margherita")), {"Pizza", "Food", "Cheesy"})
        self.assertEqual(self.types("", ("x", TYPE, "Marinara")), {"Pizza", "Food"})
        self.assertIn("Whatever is a Margherita is a Cheesy, because every Margherita has topping "
                      "a Mozzarella, which is a Cheese.", self.sentences(""))
        self.assertEqual(read(self.WORDS).unused, {EXISTS: 1})

    def test_no_link_and_no_record_is_made_up(self) -> None:
        found = reason(read(self.WORDS), [("x", TYPE, "Margherita")])
        self.assertEqual({predicate for _, predicate, _ in found.conclusions}, {TYPE})
        self.assertEqual({subject for subject, _, _ in found.conclusions}, {"x"})

    def test_part_of_a_definition_can_be_met_by_a_link(self) -> None:
        turtle = f""":Vegan owl:equivalentClass {both(
            some(":contains", ":Cheese"), some(":topping", ":Tomato"))} ."""
        facts = [("x", TYPE, "Margherita"), ("x", "topping", "y"), ("y", TYPE, "Tomato")]
        self.assertIn("Vegan", self.types(turtle, *facts))
        self.assertNotIn("Vegan", self.types(turtle, *facts[:2]))
        self.assertIn("Vegan", self.types(turtle, facts[0], ("x", TYPE, "Marinara")))

    def test_definitions_build_on_each_other(self) -> None:
        """Cheese is dairy by definition only, and that shows one step further down."""
        turtle = f"""
            :Cheese rdfs:subClassOf {some(':contains', ':Food')} .
            :Dairy owl:equivalentClass {some(':contains', ':Food')} .
            :Vegan owl:equivalentClass {some(':topping', ':Dairy')} ."""
        self.assertIn("Vegan", self.types(turtle, ("x", TYPE, "Margherita")))
        self.assertNotIn("Vegan", self.types(turtle, ("x", TYPE, "Marinara")))
        self.assertIn("Dairy", self.types(turtle, ("x", TYPE, "Mozzarella")))

    def test_the_class_at_the_start_of_a_link(self) -> None:
        """An ice cream with a topping is a pizza, as the tutorial warns."""
        turtle = f"""
            :topping rdfs:domain :Pizza . :Icecream owl:disjointWith :Pizza ;
                rdfs:subClassOf {some(':topping', ':Tomato')} ."""
        self.assertIn("Pizza", self.types(turtle, ("x", TYPE, "Icecream")))
        self.assertEqual([record for record, _ in self.clashes], ["x"])
        self.assertIn("Whatever is an Icecream is a Pizza, because every Icecream has topping a "
                      "Tomato.", self.sentences(turtle))

    def test_what_a_class_rules_out(self) -> None:
        turtle = f"""
            :Vegan rdfs:subClassOf [ owl:complementOf {some(':contains', ':Cheese')} ] ."""
        self.types(turtle, ("x", TYPE, "Margherita"), ("x", TYPE, "Vegan"))
        self.assertEqual({record for record, _ in self.clashes}, {"x"})
        self.types(turtle, ("x", TYPE, "Marinara"), ("x", TYPE, "Vegan"))
        self.assertEqual(self.clashes, [])

    def test_links_that_add_up(self) -> None:
        turtle = f"""
            :contains a owl:TransitiveProperty .
            :Tomato rdfs:subClassOf {some(':contains', ':Food')} .
            :Vegan owl:equivalentClass {some(':contains', ':Food')} ."""
        self.assertIn("Vegan", self.types(turtle, ("x", TYPE, "Marinara")))
        self.assertIn("Vegan", self.types(turtle, ("x", "contains", "y"), ("y", TYPE, "Tomato")))

    def test_nothing_is_known_about_what_else_a_typical_member_is_linked_to(self) -> None:
        """Not every mozzarella is on a margherita, and one that is need not be the only topping."""
        turtle = f"""
            :on owl:inverseOf :topping ; a owl:ObjectProperty ; rdfs:label "on" .
            :topping rdfs:range :Dairy ; a owl:FunctionalProperty .
            :Vegan owl:equivalentClass {some(':on', ':Pizza')} ."""
        self.assertEqual(self.types(turtle, ("x", TYPE, "Mozzarella")), {"Cheese", "Topping"})
        turtle = f"""
            :Margherita rdfs:subClassOf {some(':topping', ':Tomato')} .
            :Vegan owl:equivalentClass {some(':topping', both(':Tomato', ':Mozzarella'))} ."""
        self.assertNotIn("Vegan", self.types(turtle, ("x", TYPE, "Margherita")))

    def test_conditions_and_records_in_place_of_a_class(self) -> None:
        """Whatever has a topping contains some food, and so does u."""
        turtle = f"""
            {some(':topping', 'owl:Thing')} rdfs:subClassOf {some(':contains', ':Food')} .
            [ owl:oneOf ( :u ) ] rdfs:subClassOf {some(':contains', ':Food')} .
            :Vegan owl:equivalentClass {some(':contains', ':Food')} ."""
        self.assertIn("Vegan", self.types(turtle, ("x", "topping", "y")))
        self.assertEqual(self.types(turtle, ("x", TYPE, "Food")), set())
        ontology = read(self.WORDS + turtle)
        self.assertEqual({fact for fact in reason(ontology, []).conclusions},
                         {("u", TYPE, "Vegan")})
        self.assertIn("u is a Vegan, because u contains a Food.", self.sentences(turtle))

    def test_what_a_rule_assumes_about_a_record_is_not_taken_for_granted(self) -> None:
        swrl = "http://www.w3.org/2003/11/swrl#"
        turtle = f"""
            @prefix swrl: <{swrl}> . :v a swrl:Variable .
            [] a swrl:Imp ; swrl:body (
                    [ a swrl:ClassAtom ; swrl:classPredicate :Food ; swrl:argument1 :u ]
                    [ a swrl:ClassAtom ; swrl:classPredicate :Tomato ; swrl:argument1 :v ] ) ;
                swrl:head ( [ a swrl:ClassAtom ; swrl:argument1 :v ;
                    swrl:classPredicate {some(':contains', ':Food')} ] ) .
            :Marinara rdfs:subClassOf {some(
                ':topping', '[ owl:onProperty :contains ; owl:hasValue :u ]')} .
            :Vegan owl:equivalentClass {some(':topping', some(':contains', ':Food'))} .
            :Dairy owl:equivalentClass {some(':contains', ':Food')} ."""
        self.assertNotIn("Vegan", self.types(turtle, ("x", TYPE, "Marinara")))
        self.assertNotIn("Dairy", self.types(turtle, ("x", TYPE, "Tomato")))
        self.assertIn("Dairy", self.types(turtle, ("x", TYPE, "Tomato"), ("u", TYPE, "Food")))

    def test_too_many_classes_leave_the_links_alone(self) -> None:
        names = [f"Kind{i}" for i in range(120)]
        turtle = words(" ".join(names), "") + "".join(
            f":{name} rdfs:subClassOf {some(':contains', ':Cheese')} .\n" for name in names) + (
            f":Vegan owl:equivalentClass {some(':contains', ':Cheese')} .")
        self.assertIn("Vegan", self.types(turtle, ("x", "contains", "y"), ("y", TYPE, "Cheese")))
        self.assertEqual(read(self.WORDS + turtle).unused[WAYS], 1)


class Maker:
    """Random axioms about what exists. `free` adds some that look back along a link."""

    def __init__(self, seed: int, free: bool) -> None:
        self._random = Random(seed)
        self._free = free

    def one(self, names: str) -> str:
        return ":" + self._random.choice(names)

    def expression(self, depth: int = 2) -> str:
        kind = self._random.randrange(6) if depth else 0
        if kind < 2:
            return self.one("ABCDE")
        if kind < 5:
            end = "owl:Thing" if kind == 2 else self.expression(depth - 1)
            return some(self.one("pqr"), end)
        return both(self.expression(depth - 1), self.expression(depth - 1))

    def axiom(self) -> str:
        p, q = self.one("pqr"), self.one("pqr")
        options = [
            f"{self.one('ABCDE')} rdfs:subClassOf {some(p, self.expression(1))} .",
            f"{self.one('ABCDE')} rdfs:subClassOf {self.expression()} .",
            f"{self.one('ABCDE')} owl:equivalentClass {self.expression()} .",
            f"{self.expression()} rdfs:subClassOf {self.one('ABCDE')} .",
            f"{self.expression(1)} rdfs:subClassOf {self.expression(1)} .",
            f"{p} rdfs:subPropertyOf {q} .", f"{p} rdfs:domain {self.expression(1)} .",
            f"{p} a owl:TransitiveProperty ."]
        if self._free:
            options += [
                f"{p} rdfs:range {self.one('ABCDE')} .", f"{p} owl:inverseOf {q} .",
                f"{p} a owl:SymmetricProperty .", f"{p} owl:propertyChainAxiom ( {q} {p} ) .",
                f"{self.one('ABCDE')} rdfs:subClassOf [ owl:onProperty {p} ; "
                f"owl:allValuesFrom {self.one('ABCDE')} ] .",
                f"{some(f'[ owl:inverseOf {p} ]', self.one('ABCDE'))} rdfs:subClassOf :A ."]
        return self._random.choice(options)

    def axioms(self) -> str:
        return "\n".join(self.axiom() for _ in range(self._random.randrange(5, 12)))

    def records(self) -> list[tuple[str, str, str]]:
        return sorted({(self._random.choice("xyz"), TYPE, self.one("ABCDE")[1:])
                       for _ in range(3)} | {
            (self._random.choice("xyz"), self.one("pqr")[1:], self._random.choice("xyz"))
            for _ in range(self._random.randrange(4))})


Facts = list[tuple[str, str, str]]
WORDS = words("A B C D E", "p q r")
MOST_RECORDS = 60


def with_witnesses(turtle: str, facts: Facts, deep: int) -> set[tuple[str, str, str]] | None:
    """What follows once everything that must exist has a record of its own.

    That is what OWL means by "some", up to a certain depth, and needs nothing of what is tested
    here. It makes up records without end, so no release could do it. Nothing if they get many.
    """
    graph = Graph().parse(data=turtle, format="turtle")
    with patch("release.ontology.study", lambda *_: Certain()):
        ontology = read(turtle)
    records = {s for s, _, _ in facts} | {o for _, p, o in facts if p != TYPE}
    depth = dict.fromkeys(sorted(records), 0)
    known, done = set(facts), set()

    def belong(record: str, node: URIRef | BNode) -> None:
        """Take in all that the ontology says about the members of a class or expression."""
        if (record, node) in done or node == OWL.Thing:
            return
        done.add((record, node))
        if isinstance(node, URIRef):
            known.add((record, TYPE, node.removeprefix(T)))
        for wider in [*graph.objects(node, RDFS.subClassOf), *graph.objects(
                node, OWL.equivalentClass), *graph.subjects(OWL.equivalentClass, node)]:
            belong(record, wider)
        for members in graph.objects(node, OWL.intersectionOf):
            for one in Collection(graph, members):
                belong(record, one)
        for filler in graph.objects(node, OWL.someValuesFrom):
            if depth[record] < deep and len(depth) < MOST_RECORDS:
                witness = f"w{len(depth)}"
                depth[witness] = depth[record] + 1
                known.add((record, graph.value(node, OWL.onProperty).removeprefix(T), witness))
                belong(witness, filler)

    def meets(record: str, node: URIRef | BNode) -> bool:
        if isinstance(node, URIRef):
            return node == OWL.Thing or (record, TYPE, node.removeprefix(T)) in known
        for members in graph.objects(node, OWL.intersectionOf):
            return all(meets(record, one) for one in Collection(graph, members))
        link = graph.value(node, OWL.onProperty).removeprefix(T)
        return any(meets(target, graph.value(node, OWL.someValuesFrom))
                   for subject, predicate, target in list(known)
                   if (subject, predicate) == (record, link))

    conditions = [(narrow, wide) for narrow, wide in graph.subject_objects(RDFS.subClassOf)
                  if isinstance(narrow, BNode)]
    before = -1
    while before != len(known):
        before = len(known)
        recorded = sorted(known)
        for subject, predicate, target in [*recorded, *infer(
                recorded, ontology.content.facts, ontology.rules, (),
                ontology.own_rules).conclusions]:
            known.add((subject, predicate, target))
            if predicate == TYPE:
                belong(subject, URIRef(T + target))
            for kind in graph.objects(URIRef(T + predicate), RDFS.domain):
                belong(subject, kind)
        for narrow, wide in conditions:
            for record in list(depth):
                if meets(record, narrow):
                    belong(record, wide)
        if len(depth) == MOST_RECORDS:
            return None
    found = infer(sorted(known), ontology.content.facts, ontology.rules, (),
                  ontology.own_rules).conclusions
    return {(subject, predicate, target) for subject, predicate, target in {*known, *found}
            if not subject.startswith("w") and (predicate == TYPE or target[0] != "w")}


def compare(test: unittest.TestCase, seed: int, free: bool, deep: int = 4) -> int:
    """Without axioms that look back along a link, exactly the same has to follow.

    That isn't so in a rare case, which docs/reasoning.md names under "What exists without a name".
    """
    maker = Maker(seed, free)
    turtle, facts = WORDS + maker.axioms(), maker.records()
    ontology = read(turtle)
    ours = {*facts, *reason(ontology, facts).conclusions}
    wanted = with_witnesses(turtle, facts, deep)
    if wanted is None:
        return 0
    said = f"seed {seed}\n{turtle}\n{facts}"
    test.assertLessEqual(ours, wanted, said)
    if not free:
        test.assertEqual(ours, wanted, said)
    with patch("release.ontology.study", lambda *_: Certain()):
        return len(ours) - len({*facts, *reason(read(turtle), facts).conclusions})


class WitnessTests(unittest.TestCase):
    def test_the_same_follows_as_with_a_record_for_everything_that_must_exist(self) -> None:
        self.assertGreater(sum(compare(self, seed, False) for seed in range(60)), 10)

    def test_the_order_of_the_input_never_matters(self) -> None:
        for seed in range(40):
            maker, random = Maker(seed, True), Random(seed)
            triples = [quad.triple for quad in pyoxigraph.parse(
                (WORDS + maker.axioms()).encode(), pyoxigraph.RdfFormat.TURTLE)]
            found = []
            for _ in range(2):
                random.shuffle(triples)
                content = read_ontology("words", triples, Names({T: ""}), RULES).content
                found.append((content.facts, {
                    key: (rule.label, rule.sentence) for key, rule in content.rules.items()}))
            self.assertEqual(*found, f"seed {seed}")

    def test_never_more_than_that_follows(self) -> None:
        self.assertGreater(sum(compare(self, seed, True) for seed in range(60)), 5)


if __name__ == "__main__":
    unittest.main()
