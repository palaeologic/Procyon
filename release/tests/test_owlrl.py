"""Small random ontologies and records, where owlrl has to reach the same conclusions.

owlrl is a separate implementation of the OWL 2 RL rules. What differs on purpose:

- What is said about a record isn't copied to those that are the same (eq-rep-s, -p and -o). The
  class below leaves those three rules out, and keeps the rest of Table 4.
- Nothing is the same as itself, and nobody needs to hear that a record belongs to owl:Thing or to
  an expression without a name.
- Conclusions are about records. What follows for classes and relationships shows in those.
- Attributes are never concluded, only used.
- Two different values where one is possible are a contradiction. owlrl doesn't compare values.
- From "every A has some B", owlrl finds only a part of what follows. test_typical.py checks the
  rest in another way.

Not compared here, because owlrl 7.6.2 gets them wrong: `owl:hasKey`, where it forgets to compare
the last key, and `owl:AllDifferent`, where it forgets the last record. And what OWL 2 RL doesn't
have: `owl:hasSelf`, `owl:disjointUnionOf`, sizes of values, SWRL and people's own rules.
"""

from random import Random
import unittest

from owlrl.OWLRL import OWLRL_Semantics
from rdflib import BNode, Graph, URIRef
from rdflib.namespace import OWL, RDF
import pyoxigraph

from release.ontology import read_ontology
from release.owl import EXISTS
from release.reasoner import infer
from release.terms import SWITCHES, Names
from release.tests.proofs import check
from release.tests.support import PREFIXES

T = "https://example.org/t/"
CLASSES, LINKS, RECORDS = "ABCDE", "pqrs", "uvwxyz"
WORDS = "".join(f':{name} a owl:Class ; rdfs:label "{name}" .\n' for name in CLASSES) + "".join(
    f':{name} a owl:ObjectProperty ; rdfs:label "{name}" .\n' for name in LINKS) + (
    ':size a owl:DatatypeProperty ; rdfs:label "Size" ; rdfs:range xsd:integer .\n')


class Closure(OWLRL_Semantics):
    """OWL 2 RL without copying facts between records that are the same."""

    def _equality(self, triple: tuple, cycle_num: int) -> None:
        subject, predicate, target = triple
        if predicate == OWL.sameAs:
            self.store_triple((target, OWL.sameAs, subject))
            for third in self.graph.objects(target, OWL.sameAs):
                self.store_triple((subject, OWL.sameAs, third))
            if any(pair in self.graph for pair in ((subject, OWL.differentFrom, target),
                                                   (target, OWL.differentFrom, subject))):
                self.add_error("same and different")


class Maker:
    """Writes random axioms that OWL 2 RL allows, and random records to go with them.

    With `exists`, some also say that something exists, which is beyond that profile.
    """

    def __init__(self, seed: int, exists: bool) -> None:
        self._random = Random(seed)
        self._exists = exists

    def one(self, names: str) -> str:
        return ":" + self._random.choice(names)

    def link(self) -> str:
        return self.one(LINKS) if self._random.random() < 0.85 else (
            f"[ owl:inverseOf {self.one(LINKS)} ]")

    def condition(self, depth: int = 2) -> str:
        kind = self._random.randrange(8) if depth else 0
        inner = depth - 1
        if kind < 2:
            return self.one(CLASSES)
        if kind in (2, 3):
            name = ("intersectionOf", "unionOf")[kind - 2]
            return (f"[ a owl:Class ; owl:{name} ( {self.condition(inner)} "
                    f"{self.condition(inner)} ) ]")
        if kind == 4:
            return f"[ a owl:Class ; owl:oneOf ( {self.one(RECORDS)} {self.one(RECORDS)} ) ]"
        if kind == 5:
            return f"[ owl:onProperty {self.link()} ; owl:hasValue {self.one(RECORDS)} ]"
        if kind == 6:
            return f"[ owl:onProperty :size ; owl:hasValue {self._random.randrange(3)} ]"
        filler = "owl:Thing" if self._random.random() < 0.3 else self.condition(inner)
        return f"[ owl:onProperty {self.link()} ; owl:someValuesFrom {filler} ]"

    def consequence(self, depth: int = 2) -> str:
        kind = self._random.randrange(12 if self._exists else 9) if depth else 0
        inner = depth - 1
        if kind < 3:
            return self.one(CLASSES)
        if kind == 3:
            return (f"[ a owl:Class ; owl:intersectionOf ( {self.consequence(inner)} "
                    f"{self.consequence(inner)} ) ]")
        if kind == 4:
            return f"[ a owl:Class ; owl:complementOf {self.condition(inner)} ]"
        if kind == 5:
            return f"[ owl:onProperty {self.link()} ; owl:hasValue {self.one(RECORDS)} ]"
        if kind > 8:
            return f"[ owl:onProperty {self.one(LINKS)} ; owl:someValuesFrom {self.one(CLASSES)} ]"
        most = f'"{self._random.randrange(2)}"^^xsd:nonNegativeInteger'
        if kind == 6:
            return f"[ owl:onProperty {self.link()} ; owl:maxCardinality {most} ]"
        if kind == 7:
            return (f"[ owl:onProperty {self.link()} ; owl:maxQualifiedCardinality {most} ; "
                    f"owl:onClass {self.condition(inner)} ]")
        return f"[ owl:onProperty {self.link()} ; owl:allValuesFrom {self.consequence(inner)} ]"

    def axiom(self) -> str:
        p, q = self.one(LINKS), self.one(LINKS)
        kind = self._random.choice(("Symmetric", "Transitive", "Functional", "InverseFunctional",
                                    "Asymmetric", "Irreflexive"))
        return self._random.choice((
            lambda: f"{self.condition()} rdfs:subClassOf {self.consequence()} .",
            lambda: f"{self.condition()} rdfs:subClassOf {self.consequence()} .",
            lambda: f"{self.one(CLASSES)} owl:equivalentClass {self.one(CLASSES)} .",
            lambda: f"{self.one(CLASSES)} owl:equivalentClass [ owl:intersectionOf "
                    f"( {self.one(CLASSES)} [ owl:onProperty {p} ; owl:hasValue "
                    f"{self.one(RECORDS)} ] ) ] .",
            lambda: f"{self.condition(1)} owl:disjointWith {self.condition(1)} .",
            lambda: f"[] a owl:AllDisjointClasses ; owl:members "
                    f"( {' '.join(':' + name for name in self._random.sample(CLASSES, 3))} ) .",
            lambda: f"{p} rdfs:domain {self.consequence(1)} .",
            lambda: f"{p} rdfs:range {self.consequence(1)} .",
            lambda: f":size rdfs:domain {self.one(CLASSES)} .",
            lambda: f"{p} rdfs:subPropertyOf {self.link()} .",
            lambda: f"{p} owl:equivalentProperty {q} .",
            lambda: f"{p} owl:inverseOf {q} .",
            lambda: f"{p} owl:propertyDisjointWith {q} .",
            lambda: f"{p} owl:propertyChainAxiom ( {self.link()} {self.link()} ) .",
            lambda: f"{p} owl:propertyChainAxiom ( {q} {p} {self.link()} ) .",
            lambda: f"{p} a owl:{kind}Property .",
            lambda: f"{p} a owl:{kind}Property .",
            lambda: ":size a owl:InverseFunctionalProperty .",
            lambda: f"[] a owl:NegativePropertyAssertion ; owl:sourceIndividual "
                    f"{self.one(RECORDS)} ; owl:assertionProperty {p} ; "
                    f"owl:targetIndividual {self.one(RECORDS)} .",
        ))()

    def axioms(self) -> str:
        return "\n".join(self.axiom() for _ in range(self._random.randrange(4, 14)))

    def records(self) -> list[tuple[str, ...]]:
        some = self._random.randrange
        facts = {(self.one(RECORDS)[1:], self.one(LINKS)[1:], self.one(RECORDS)[1:])
                 for _ in range(some(4, 12))}
        facts |= {(self.one(RECORDS)[1:], "rdf_type", self.one(CLASSES)[1:])
                  for _ in range(some(2, 7))}
        pairs = {(self.one(RECORDS)[1:], self._random.choice(("owl_sameAs", "owl_differentFrom")),
                  self.one(RECORDS)[1:]) for _ in range(some(3))}
        return sorted(facts | {pair for pair in pairs if pair[0] != pair[2]})

    def values(self) -> list[tuple[str, ...]]:
        return sorted({(self.one(RECORDS)[1:], "size", str(self._random.randrange(3)), "integer",
                        "") for _ in range(self._random.randrange(4))})


IRIS = {"rdf_type": RDF.type, "owl_sameAs": OWL.sameAs, "owl_differentFrom": OWL.differentFrom}


def expected(turtle: str, facts: list, values: list) -> tuple[set[tuple[str, ...]], bool]:
    """What owlrl concludes about records, and whether it found something wrong."""
    graph = Graph().parse(data=turtle, format="turtle")
    for subject, predicate, target in facts:
        graph.add((URIRef(T + subject), IRIS.get(predicate, URIRef(T + predicate)),
                   URIRef(T + target)))
    for subject, predicate, number, *_ in values:
        graph.parse(data=f"<{T}{subject}> <{T}{predicate}> {number} .", format="turtle")
    before = set(graph)
    closure = Closure(graph, False, False)
    closure.closure()
    keys = {iri: key for key, iri in IRIS.items()}
    found = set()
    for subject, predicate, target in set(graph) - before:
        terms = [str(term).removeprefix(T) for term in (subject, predicate, target)]
        if terms[0] in RECORDS and not isinstance(target, BNode) and (
                terms[2] in (CLASSES if predicate == RDF.type else RECORDS)) and not (
                predicate == OWL.sameAs and subject == target):
            found.add((terms[0], keys.get(predicate, terms[1]), terms[2]))
    return found, bool(closure.error_messages)


def compare(test: unittest.TestCase, seed: int, exists: bool = False) -> tuple[int, bool]:
    maker = Maker(seed, exists)
    turtle = PREFIXES + WORDS + maker.axioms()
    facts, values = maker.records(), maker.values()
    ontology = read_ontology("words", [quad.triple for quad in pyoxigraph.parse(
        turtle.encode(), pyoxigraph.RdfFormat.TURTLE)], Names({T: ""}),
        [rule for rules in SWITCHES.values() for rule in rules])
    test.assertEqual(ontology.unused.keys() - {EXISTS}, set(), turtle)
    found = infer(facts, ontology.content.facts, ontology.rules, values, ontology.own_rules,
                  set(RECORDS))
    check(found, facts, ontology.content.facts, values, ontology.own_rules)
    wanted, wrong = expected(turtle, facts, values)
    said = f"seed {seed}\n{turtle}\n{facts}\n{values}"
    if exists:
        test.assertLessEqual(wanted, set(found.conclusions), said)
        test.assertTrue(found.contradictions or not wrong, said)
    else:
        test.assertEqual(set(found.conclusions), wanted, said)
        test.assertEqual(bool(found.contradictions), wrong, said)
    return len(wanted), wrong


class ComparisonTests(unittest.TestCase):
    def test_the_same_conclusions_as_owlrl(self) -> None:
        results = [compare(self, seed) for seed in range(60)]
        # The examples have to say something, or agreeing on them means nothing.
        self.assertGreater(sum(count for count, _ in results), 1000)
        self.assertGreater(sum(wrong for _, wrong in results), 20)

    def test_no_less_than_owlrl_about_what_only_exists(self) -> None:
        for seed in range(30):
            compare(self, seed, exists=True)


if __name__ == "__main__":
    unittest.main()
