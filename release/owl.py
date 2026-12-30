"""Turn what OWL says in whole expressions into rules, the way the OWL 2 RL profile does.

An expression means one thing as a condition and another as a consequence. "Expresses some CD4" is
easy to check, but when it follows from a class it only says that something exists, and Procyon
never makes up a record. It can still be the reason why the members of a class meet a condition,
which typical.py finds out. What can't become a rule is counted by kind.
"""

from collections import Counter, defaultdict
from collections.abc import Callable, Collection, Iterable, Iterator, Mapping, Sequence
from dataclasses import dataclass
from itertools import combinations, count
from typing import Any, NamedTuple
from urllib.parse import unquote

from pyoxigraph import BlankNode, Literal, NamedNode, Triple

from .rules import Pattern, Rule, Term, Test, WrittenRule, numbered, write
from .sentences import Wording, listed, shorten
from .terms import DISJOINT, DISJOINT_PROPERTY, OWL, RDF, RDFS, RESERVED, SUBCLASS, SUBPROPERTY, XSD
from .text import DESCRIPTIONS, LABELS

SWRL = "http://www.w3.org/2003/11/swrl#"
BUILT_IN = "http://www.w3.org/2003/11/swrlb#"
ENABLED = "http://swrl.stanford.edu/ontologies/3.3/swrla.owl#isRuleEnabled"
IS_A, THING, NOTHING, SAME, DIFFERENT = (
    RDF + "type", OWL + "Thing", OWL + "Nothing", OWL + "sameAs", OWL + "differentFrom")
FACETS = {"minInclusive": ">=", "minExclusive": ">", "maxInclusive": "<=", "maxExclusive": "<"}
BUILT_INS = {"equal": "=", "notEqual": "!=", "lessThan": "<", "lessThanOrEqual": "<=",
             "greaterThan": ">", "greaterThanOrEqual": ">="}
MOST_WAYS = 100
# Between two terms these are ordinary statements, and no expressions.
PLAIN = {RDFS + "subClassOf", OWL + "equivalentClass", OWL + "disjointWith", RDFS + "domain",
         RDFS + "range", RDFS + "subPropertyOf", OWL + "equivalentProperty",
         OWL + "propertyDisjointWith"}

EXISTS = "statements that something exists, without saying what"
MISSING = "conditions that need to know what is missing, such as “not” and “only”"
NUMBERED = "restrictions with a number above one"
EITHER = "“or” in what follows from a class"
RANGES = "ranges of values"
ATTRIBUTES = "attributes that would follow"
UNKNOWN = "expressions with terms that the ontology doesn't declare"
SWITCHED_OFF = "axioms for rules that aren't switched on"
WAYS = "expressions with too many alternatives"
REFLEXIVE = "reflexive relationships"
OTHER = "other expressions"
SWRL_PARTS = "SWRL rules with parts that Procyon doesn't know"
SWRL_OFF = "SWRL rules that are disabled"

Node = NamedNode | BlankNode | Literal | Triple
Said = dict[str, list[Any]]


class _Unused(Exception):
    """Something that can't be part of a rule. The message says what kind of thing it is."""


@dataclass(frozen=True)
class Some:
    """Stands at the end of a link for something that exists. `node` says what it belongs to."""

    node: Any


class Case(NamedTuple):
    """Something that always has a certain link, such as each member of a class, and why."""

    when: tuple[Pattern, ...]
    subject: Term
    reason: str


class Certain(NamedTuple):
    """What follows because something exists, as typical.py finds out."""

    # Who meets each of the conditions in `asked`.
    meets: Mapping[Any, Sequence[Case]] = {}
    # Who belongs to the class at the start of a relationship: its IRI, that of the class, a case.
    starts: Sequence[tuple[str, str, Case]] = ()
    # Every class that the members of a class belong to as well.
    belongs: Mapping[str, Collection[str]] = {}
    # Positions in `exists` of the axioms behind all this.
    used: Collection[int] = ()
    transitive: Collection[str] = ()


class _Part(NamedTuple):
    """Conditions that hold together, and the nodes of the source that they come from."""

    when: tuple[Pattern, ...] = ()
    tests: tuple[Test, ...] = ()
    nodes: tuple[Any, ...] = ()
    # Why the members of a class meet a condition that asks for a link.
    reasons: tuple[str, ...] = ()

    def __add__(self, other: Any) -> "_Part":
        return _Part(*(mine + its for mine, its in zip(self, other)))


class Axioms:
    """`kinds` says what each declared term is. `labels` has the names of those terms.

    `facts` are the axioms that come down to a statement between two terms, written as IRI, key
    and IRI. `rules` are the others. `left_out` counts statements, and `unused` what they said.
    `exists` holds what only says that something exists, and `asked` the conditions that ask for
    it. Both are for typical.py, which finds out what is `certain`.
    """

    def __init__(self, statements: Iterable[Triple], kinds: Mapping[str, str],
                 labels: Mapping[str, str], attributes: Mapping[str, str],
                 switches: Collection[str], certain: Certain = Certain()) -> None:
        self._kinds = kinds
        self._labels = labels
        self._attributes = attributes
        self._switches = switches
        self._certain = certain
        self._wording = Wording(self._name, attributes)
        self._numbers = count()
        self._about: dict[Any, Said] = defaultdict(lambda: defaultdict(list))
        self._used: set[Any] = set()
        self._open: list[Any] = []
        self.facts: dict[tuple[str, str, str], None] = {}
        self.rules: dict[str, WrittenRule] = {}
        self.exists: list[Rule] = []
        self.asked: dict[Any, None] = {}
        self.unused: Counter[str] = Counter()
        statements = list(statements)
        for subject, predicate, target in statements:
            self._about[subject][predicate.value].append(target)
        # Lists of records that are all different, for SWRL rules that ask for it.
        self._different: list[tuple[str, ...]] = []
        for subject, predicate, target in statements:
            if predicate.value == IS_A and target == NamedNode(OWL + "AllDifferent"):
                self._attempt(self._note_different, subject)
        for triple in statements:
            handle = self._handler(triple)
            if handle and self._attempt(handle, triple.subject, triple.object, triple):
                self._used.add(triple)
        for link, kind, case in certain.starts:
            self._attempt(self._imply, NamedNode(link), [self._put_case(0, case)],
                          [(_Part(), (0, IS_A, kind))])
        self.left_out = sum(triple not in self._used and triple.subject not in self._used
                            for triple in statements)

    def _handler(self, triple: Triple) -> Callable[[Any, Any, Triple], bool] | None:
        subject, predicate, target = triple
        if isinstance(subject, NamedNode) and isinstance(target, NamedNode) and (
                predicate.value in PLAIN and target.value != NOTHING):
            # A statement between two terms that is still here is one that nobody needs.
            return None
        if predicate.value == IS_A:
            return {
                OWL + "AllDisjointClasses": self._all_disjoint,
                OWL + "AllDisjointProperties": self._all_disjoint_properties,
                OWL + "AllDifferent": self._all_different,
                OWL + "NegativePropertyAssertion": self._negative,
                OWL + "ReflexiveProperty": self._reflexive,
                SWRL + "Imp": self._swrl,
            }.get(getattr(target, "value", ""))
        if isinstance(subject, BlankNode) and predicate.value.startswith(OWL) and (
                predicate.value not in (OWL + "equivalentClass", OWL + "disjointWith")):
            return None
        return {
            RDFS + "subClassOf": self._subclass, OWL + "equivalentClass": self._equivalent,
            OWL + "disjointWith": self._disjoint, OWL + "disjointUnionOf": self._disjoint_union,
            OWL + "intersectionOf": self._defined, OWL + "unionOf": self._defined,
            OWL + "oneOf": self._defined, OWL + "complementOf": self._defined,
            RDFS + "domain": self._domain, RDFS + "range": self._range,
            RDFS + "subPropertyOf": self._subproperty,
            OWL + "equivalentProperty": self._equivalent_property,
            OWL + "propertyDisjointWith": self._disjoint_property,
            OWL + "propertyChainAxiom": self._chain, OWL + "hasKey": self._key,
            OWL + "differentFrom": self._differs,
        }.get(predicate.value)

    # Axioms about classes

    def _subclass(self, narrower: Any, broader: Any, _: Triple) -> bool:
        about = narrower if isinstance(narrower, NamedNode) else broader
        return self._imply(about, self._condition(0, narrower), self._consequences(0, broader))

    def _equivalent(self, one: Any, other: Any, triple: Triple) -> bool:
        return any([self._attempt(self._subclass, one, other, triple),
                    self._attempt(self._subclass, other, one, triple)])

    def _attempt(self, handle: Callable[..., Any], *arguments: Any) -> bool:
        """Part of an axiom may work when another doesn't."""
        try:
            return bool(handle(*arguments))
        except _Unused as problem:
            self.unused[str(problem)] += 1
            return False

    def _defined(self, name: Any, _: Any, triple: Triple) -> bool:
        """A named class with an expression of its own, which means the two are equivalent."""
        said = {triple.predicate.value: [triple.object]}
        kind = _Part(((0, IS_A, self._class(name)),))

        def enough(*_: Any) -> bool:
            return self._imply(name, self._ways(0, said), [(_Part(), (0, IS_A, name.value))])

        def follows(*_: Any) -> bool:
            return self._imply(name, [kind], self._follows(0, said))

        return any([self._attempt(enough), self._attempt(follows)])

    def _disjoint(self, one: Any, other: Any, _: Triple) -> bool:
        about = one if isinstance(one, NamedNode) else other
        return self._never(about, [a + b for a in self._condition(0, one)
                                   for b in self._condition(0, other)])

    def _all_disjoint(self, node: Any, _: Any, triple: Triple) -> bool:
        members = [member for head in self._members_of(node) for member in self._list(head)]
        return self._separate(members, "Separate classes", node, *self._members_of(node))

    def _separate(self, members: Sequence[Any], label: str, *nodes: Any) -> bool:
        self._require("rule_contradictions")
        # Other files may declare the rest. What is said about these still holds.
        named = [one.value for one in members
                 if isinstance(one, NamedNode) and self._kinds.get(one.value) == "class"]
        self._mark(*nodes)
        if len(named) == 2:
            self._state(named[0], DISJOINT, named[1])
        elif len(named) > 2:
            # One rule instead of one for each pair, which would be thousands for a long list.
            sentence = f"Nothing is more than one of these: {listed(self._names(named))}."
            self._add("rule_contradictions", label, _Part(
                ((0, IS_A, 1), (0, IS_A, 2)),
                (Test("IN", 1, tuple(named)), Test("IN", 2, tuple(named)), Test("!=", 1, 2))),
                (0, IS_A, NOTHING), sentence)
        for one, other in combinations(members, 2):
            if not isinstance(one, NamedNode) or not isinstance(other, NamedNode):
                self._attempt(self._disjoint, one, other, None)
        return True

    def _disjoint_union(self, name: Any, members: Any, _: Triple) -> bool:
        parts = list(self._list(members))
        for part in parts:
            self._attempt(self._subclass, part, name, None)
        # That each record is in one of the parts can't be used: nobody knows in which.
        self.unused[EITHER] += 1
        self._attempt(self._separate, parts, f"Definition of {self._name(name.value)}", members)
        return members in self._used

    def _key(self, name: Any, properties: Any, _: Triple) -> bool:
        links = list(self._list(properties))
        same = _Part()
        for link in links:
            value = self._fresh()
            same += self._link(0, link, value) + self._link(1, link, value)
        told = "" if name.value == THING else f"{self._name(name.value)} "
        keys = listed([f"“{self._name(_named(link))}”" for link in links])
        here = _Part(nodes=(properties,))
        return self._imply(
            name, [here + a + b + same for a in self._condition(0, name)
                   for b in self._condition(1, name)],
            [(_Part(), (0, SAME, 1))], f"Key of {told or 'any '}records",
            f"Two {told}records with the same {keys} are the same.")

    # Axioms about relationships

    def _domain(self, link: Any, kind: Any, _: Triple) -> bool:
        return self._imply(link, [self._link(0, link, self._fresh()), *self._always(0, link)],
                           self._consequences(0, kind))

    def _range(self, link: Any, kind: Any, _: Triple) -> bool:
        if self._is_range(kind):
            raise _Unused(RANGES)
        return self._imply(link, [self._link(self._fresh(), link, 0)], self._consequences(0, kind))

    def _subproperty(self, narrower: Any, broader: Any, _: Triple) -> bool:
        broad = self._link(0, broader, 1)
        about = narrower if isinstance(narrower, NamedNode) else broader
        return self._imply(about, [self._link(0, narrower, 1)],
                           [(_Part(nodes=broad.nodes), broad.when[0])], needs="rule_inverse")

    def _equivalent_property(self, one: Any, other: Any, triple: Triple) -> bool:
        return any([self._attempt(self._subproperty, one, other, triple),
                    self._attempt(self._subproperty, other, one, triple)])

    def _disjoint_property(self, one: Any, other: Any, _: Triple) -> bool:
        return self._never(one, [self._link(0, one, 1) + self._link(0, other, 1)])

    def _all_disjoint_properties(self, node: Any, _: Any, triple: Triple) -> bool:
        self._require("rule_contradictions")
        for head in self._members_of(node):
            for one, other in combinations(list(self._list(head)), 2):
                if isinstance(one, NamedNode) and isinstance(other, NamedNode):
                    self._state(self._relationship(one), DISJOINT_PROPERTY,
                                self._relationship(other))
                else:
                    self._attempt(self._disjoint_property, one, other, None)
        self._mark(node, *self._members_of(node))
        return True

    def _chain(self, name: Any, links: Any, _: Triple) -> bool:
        row = _Part(nodes=(links,))
        places = [0]
        for link in self._list(links):
            places.append(self._fresh())
            row += self._link(places[-2], link, places[-1])
        return self._imply(name, [row], [(_Part(), (0, self._relationship(name), places[-1]))],
                           needs="propertychain")

    def _reflexive(self, *_: Any) -> bool:
        raise _Unused(REFLEXIVE)

    # Axioms about records

    def _differs(self, one: Any, other: Any, _: Triple) -> bool:
        pair = self._individual(one), self._individual(other)
        return any([self._never(None, [_Part(((a, SAME, b),))], a)
                    for a, b in (pair, pair[::-1])])

    def _note_different(self, node: Any) -> None:
        self._different += [self._individuals(head) for head in self._members_of(node)]

    def _all_different(self, node: Any, _: Any, triple: Triple) -> bool:
        for head in self._members_of(node):
            members = self._individuals(head)
            self._add("rule_contradictions", "Different records", _Part(
                ((0, SAME, 1),), (Test("IN", 0, members), Test("IN", 1, members))),
                (0, IS_A, NOTHING), f"These are all different: {listed(self._names(members))}.")
            self._mark(node, head)
        return node in self._used

    def _negative(self, node: Any, _: Any, triple: Triple) -> bool:
        said = self._about[node]
        start, link, end = (self._only(said, OWL + name) for name in (
            "sourceIndividual", "assertionProperty", (
                "targetValue" if OWL + "targetValue" in said else "targetIndividual")))
        record = self._individual(start)
        return self._never(None, [_Part(nodes=(node,)) + self._link(
            record, link, self._end(end))], record)

    # Expressions as conditions and as consequences

    def _condition(self, x: Term, node: Any) -> list[_Part]:
        """The ways in which x can belong to a class."""
        if isinstance(node, NamedNode):
            if node.value in (THING, NOTHING):
                return [_Part()] if node.value == THING else []
            return [_Part(((x, IS_A, self._class(node)),))]
        return [way + _Part(nodes=(node,)) for way in self._enter(self._ways, x, node)]

    def _ways(self, x: Term, said: Said) -> list[_Part]:
        if members := said.get(OWL + "intersectionOf"):
            ways = [_Part()]
            for member in self._list(members[0]):
                ways = self._few([a + b for a in ways for b in self._condition(x, member)])
            asks = [{*way.when, *way.tests} for way in ways]
            # A class may meet two conditions at once. Then no way needs it for one of them only.
            return [way + _Part(nodes=tuple(members)) for way, all_of in zip(ways, asks)
                    if not way.reasons or not any(fewer < all_of for fewer in asks)]
        if members := said.get(OWL + "unionOf"):
            ways = []
            for member in self._list(members[0]):
                self._attempt(lambda one: bool(ways.extend(self._condition(x, one))), member)
            return [way + _Part(nodes=tuple(members)) for way in ways]
        if members := said.get(OWL + "oneOf"):
            several = self._individuals(members[0])
            return [_Part((), (Test("IN", x, several),), tuple(members))]
        if OWL + "onProperty" not in said:
            raise _Unused(MISSING if OWL + "complementOf" in said else OTHER)
        link = self._only(said, OWL + "onProperty")
        if values := said.get(OWL + "hasValue"):
            return [self._link(x, link, self._end(values[0]))]
        if OWL + "hasSelf" in said:
            return [self._link(x, link, x)]
        y = self._fresh()
        if fillers := said.get(OWL + "someValuesFrom"):
            filler = fillers[0]
        else:
            name, number = self._cardinality(said)
            if name not in ("minCardinality", "minQualifiedCardinality"):
                raise _Unused(MISSING)
            if number > 1:
                raise _Unused(NUMBERED)
            if number == 0:
                return [_Part()]
            filler = self._qualifier(said)
        ends = ([self._sizes(y, link, filler)] if self._is_range(filler)
                else self._condition(y, filler))
        ways = [self._link(x, link, y) + end for end in ends]
        always = self._always(x, self._open[-1])
        if _named(link) in self._certain.transitive:
            always += [self._link(x, link, y) + way for way in self._always(y, self._open[-1])]
        return ways + self._few(always)

    def _always(self, x: Term, node: Any) -> list[_Part]:
        """The ways to meet a condition that asks for some link without having it on record."""
        self.asked[node] = None
        return [self._put_case(x, case) for case in self._certain.meets.get(node, ())]

    def _put_case(self, x: Term, case: Case) -> _Part:
        if isinstance(case.subject, str):
            return _Part((), (Test("IN", x, (case.subject,)),), (), (case.reason,))
        terms: dict[Any, Term] = {case.subject: x}

        def term(one: Any) -> Any:
            return terms.setdefault(one, self._fresh()) if isinstance(one, int) else one

        return _Part(tuple((term(start), link, term(end)) for start, link, end in case.when),
                     reasons=(case.reason,))

    def _few(self, ways: list[_Part]) -> list[_Part]:
        """With too many ways, those that have a reason go first. Others lead to actual links."""
        if len(ways) > MOST_WAYS and any(way.reasons for way in ways):
            self.unused[WAYS] += 1
            ways = [way for way in ways if not way.reasons]
        if len(ways) > MOST_WAYS:
            raise _Unused(WAYS)
        return ways

    def conditions(self, node: Any) -> list[_Part]:
        """The ways to meet one of the conditions in `asked`."""
        if isinstance(node, NamedNode):
            return [self._link(0, node, self._fresh())]
        return self._condition(0, node)

    def says(self, node: Any) -> list[Pattern]:
        """What holds for each member of a class or expression, whatever else is true."""
        found: list[tuple[_Part, Pattern]] = []
        self._attempt(lambda: bool(found.extend(self._consequences(0, node))))
        return [then for more, then in found
                if not more.when and not more.tests and then[0] == 0 and then[2] != NOTHING]

    def _consequences(self, x: Term, node: Any) -> list[tuple[_Part, Pattern]]:
        """What follows from x belonging to a class, each with the conditions it still needs."""
        if isinstance(node, NamedNode):
            if node.value == THING:
                return []
            return [(_Part(), (x, IS_A, self._class(node)))]
        return [(more + _Part(nodes=(node,)), then)
                for more, then in self._enter(self._follows, x, node)]

    def _enter(self, expand: Callable[[Term, Said], list], x: Term, node: Any) -> list:
        """Go into an expression, unless that is where we are already."""
        if node in self._open:
            raise _Unused(OTHER)
        self._open.append(node)
        try:
            return expand(x, self._about[node])
        finally:
            self._open.pop()

    def _follows(self, x: Term, said: Said) -> list[tuple[_Part, Pattern]]:
        wrong = (x, IS_A, NOTHING)
        if members := said.get(OWL + "intersectionOf"):
            found: list[tuple[_Part, Pattern]] = []
            for member in self._list(members[0]):
                self._attempt(lambda one: bool(found.extend(self._consequences(x, one))), member)
            return [(more + _Part(nodes=tuple(members)), then) for more, then in found]
        if OWL + "unionOf" in said:
            raise _Unused(EITHER)
        if members := said.get(OWL + "oneOf"):
            several = self._individuals(members[0])
            if len(several) > 1:
                raise _Unused(EITHER)
            return [(_Part(nodes=tuple(members)), (x, SAME, several[0]))]
        if others := said.get(OWL + "complementOf"):
            return [(way, wrong) for way in self._condition(x, others[0])]
        if OWL + "onProperty" not in said:
            raise _Unused(OTHER)
        link = self._only(said, OWL + "onProperty")
        if values := said.get(OWL + "hasValue"):
            if isinstance(values[0], Literal):
                raise _Unused(ATTRIBUTES)
            part = self._link(x, link, self._end(values[0]))
            return [(_Part(nodes=part.nodes), part.when[0])]
        if OWL + "hasSelf" in said:
            part = self._link(x, link, x)
            return [(_Part(nodes=part.nodes), part.when[0])]
        if fillers := said.get(OWL + "someValuesFrom"):
            return [self._some(x, link, fillers[0])]
        y, z = self._fresh(), self._fresh()
        if fillers := said.get(OWL + "allValuesFrom"):
            if self._is_range(fillers[0]):
                raise _Unused(RANGES)
            return [(self._link(x, link, y) + more, wrong if then[2] == NOTHING else then)
                    for more, then in self._consequences(y, fillers[0])]
        name, number = self._cardinality(said)
        filler = self._qualifier(said)
        # At least two things are also one, and that is all that can be used.
        found = [self._some(x, link, filler)] if number and not name.startswith("max") else []
        if name.startswith("min"):
            return found
        if number > 1:
            self.unused[NUMBERED] += 1
            return found
        if self._is_range(filler):
            ones, others = [self._sizes(y, link, filler)], [self._sizes(z, link, filler)]
        else:
            ones, others = self._condition(y, filler), self._condition(z, filler)
        if number == 0:
            return [(self._link(x, link, y) + one, wrong) for one in ones]
        return found + [
            (self._link(x, link, y) + self._link(x, link, z) + one + other, (y, SAME, z))
            for one in ones for other in others]

    def _some(self, x: Term, link: Any, filler: Any) -> tuple[_Part, Pattern]:
        part = self._link(x, link, 0)
        if not isinstance(link, NamedNode):
            raise _Unused(EXISTS)
        return _Part(nodes=part.nodes), (x, part.when[0][1], Some(filler))  # type: ignore

    def _cardinality(self, said: Said) -> tuple[str, int]:
        for name in ("minCardinality", "minQualifiedCardinality", "maxCardinality",
                     "maxQualifiedCardinality", "cardinality", "qualifiedCardinality"):
            for number in said.get(OWL + name, ()):
                if isinstance(number, Literal) and number.value.isdecimal():
                    return name, int(number.value)
        raise _Unused(MISSING if OWL + "allValuesFrom" in said else OTHER)

    def _qualifier(self, said: Said) -> Any:
        """The class or range that is counted. Without one, everything is."""
        for name in ("onClass", "onDataRange"):
            for node in said.get(OWL + name, ()):
                return node
        return NamedNode(THING)

    def _is_range(self, node: Any) -> bool:
        said = self._about.get(node, {})
        return (getattr(node, "value", "").startswith(XSD) or node == NamedNode(RDFS + "Literal")
                or OWL + "onDatatype" in said or NamedNode(RDFS + "Datatype") in said.get(IS_A, ())
                or any(isinstance(one, Literal) for head in said.get(OWL + "oneOf", ())
                       for one in self._list(head)))

    def _sizes(self, y: int, link: Any, node: Any) -> _Part:
        """What a value has to be like, as far as it can be compared."""
        if isinstance(node, NamedNode):
            # Its datatype is known, but only if all values of the attribute have the same one.
            if node.value != RDFS + "Literal" and (
                    node.value != XSD + self._attributes.get(_named(link), "?")):
                raise _Unused(RANGES)
            return _Part()
        said = self._about[node]
        if members := said.get(OWL + "oneOf"):
            values = tuple(self._end(one) for one in self._list(members[0]))
            return _Part((), (Test("IN", y, values),), (node, *members))
        part = _Part(nodes=(node,))
        facets = said.get(OWL + "withRestrictions")
        if not facets:
            raise _Unused(RANGES)
        for facet in self._list(facets[0]):
            for predicate, values in self._about[facet].items():
                if predicate[len(XSD):] not in FACETS or not predicate.startswith(XSD):
                    raise _Unused(RANGES)
                part += _Part((), (Test(FACETS[predicate[len(XSD):]], y, self._end(values[0])),),
                              (facet, facets[0]))
        return part

    # SWRL

    def _swrl(self, node: Any, _: Any, triple: Triple) -> bool:
        said = self._about[node]
        if any(value.value == "false" for value in said.get(ENABLED, ())):
            raise _Unused(SWRL_OFF)
        variables: dict[Any, int] = {}
        ways = [_Part(nodes=(node,))]
        for atom in self._list(self._only(said, SWRL + "body")):
            ways = self._few([a + b for a in ways for b in self._body(atom, variables)])
        label, sentence = (next((shorten(" ".join(text.value.split()), 200) for name in names
                                 for text in said.get(name, ()) if text.value.strip()), "")
                           for names in (sorted(LABELS), sorted(DESCRIPTIONS)))
        if sentence and sentence[-1] not in ".!?…":
            sentence += "."
        head = self._only(said, SWRL + "head")
        for atom in self._list(head):
            self._attempt(lambda one: self._imply(
                None, ways, self._head(one, variables), label, sentence, "swrl"), atom)
        self._mark(node, self._only(said, SWRL + "body"), head, *variables)
        return True

    def _body(self, atom: Any, variables: dict[Any, int]) -> list[_Part]:
        kind, said, first, second = self._atom(atom, variables)
        here = _Part(nodes=(atom,))
        if kind == "ClassAtom":
            return [here + way for way in self._condition(
                first, self._only(said, SWRL + "classPredicate"))]
        if kind in ("IndividualPropertyAtom", "DatavaluedPropertyAtom"):
            return [here + self._link(first, self._only(said, SWRL + "propertyPredicate"), second)]
        if kind == "SameIndividualAtom":
            if not isinstance(first, int):
                first, second = second, first
            return [here + _Part(((first, SAME, second),)),
                    here + _Part((), (Test("=", first, second),))]
        if kind == "DifferentIndividualsAtom":
            if not isinstance(first, int):
                first, second = second, first
            return [here + _Part(((first, DIFFERENT, second),)),
                    here + _Part(((second, DIFFERENT, first),)),
                    *(here + _Part((), (Test("IN", first, group), Test("!=", first, second),
                                        Test("IN", second, group))) for group in self._different)]
        name = self._only(said, SWRL + "builtin").value
        terms = [self._argument(one, variables)
                 for one in self._list(self._only(said, SWRL + "arguments"))]
        comparison = BUILT_INS.get(name[len(BUILT_IN):]) if name.startswith(BUILT_IN) else None
        if comparison is None or len(terms) != 2 or not isinstance(terms[0], int):
            raise _Unused(SWRL_PARTS)
        return [here + _Part((), (Test(comparison, terms[0], terms[1]),),
                             (self._only(said, SWRL + "arguments"),))]

    def _head(self, atom: Any, variables: dict[Any, int]) -> list[tuple[_Part, Pattern]]:
        kind, said, first, second = self._atom(atom, variables)
        here = _Part(nodes=(atom,))
        if kind == "ClassAtom":
            return [(here + more, then) for more, then in self._consequences(
                first, self._only(said, SWRL + "classPredicate"))]
        if kind == "SameIndividualAtom":
            return [(here, (first, SAME, second))]
        if kind != "IndividualPropertyAtom":
            raise _Unused(ATTRIBUTES if kind == "DatavaluedPropertyAtom" else SWRL_PARTS)
        link = self._link(first, self._only(said, SWRL + "propertyPredicate"), second)
        return [(here + _Part(nodes=link.nodes), link.when[0])]

    def _atom(self, atom: Any, variables: dict[Any, int]) -> tuple[str, Said, Any, Any]:
        said = self._about[atom]
        kinds = [kind.value[len(SWRL):] for kind in said.get(IS_A, ())
                 if isinstance(kind, NamedNode) and kind.value.startswith(SWRL)]
        first, second = (self._argument(said[SWRL + name][0], variables)
                         if SWRL + name in said else None for name in ("argument1", "argument2"))
        if len(kinds) != 1 or (first is None) != (kinds[0] == "BuiltinAtom"):
            raise _Unused(SWRL_PARTS)
        return kinds[0], said, first, second

    def _argument(self, node: Any, variables: dict[Any, int]) -> Term:
        if isinstance(node, BlankNode) or NamedNode(SWRL + "Variable") in (
                self._about.get(node, {}).get(IS_A, ())):
            return variables.setdefault(node, self._fresh())
        return self._end(node)

    # Rules

    def _imply(self, about: Any, ways: Iterable[_Part],
               consequences: Iterable[tuple[_Part, Pattern]], label: str = "",
               sentence: str = "", needs: str = "definitions") -> bool:
        """Add a rule for each way and each consequence, unless they come down to a statement."""
        ways, found = list(ways), False
        prefix = "Rule for" if needs == "swrl" else "Definition of"
        for more, then in consequences:
            for way in ways:
                part = way + more
                name = label or f"{prefix} {self._name(self._subject(about, then))}"
                found |= self._add(needs, name, part, then, sentence)
        return found

    def _never(self, about: Any, ways: Iterable[_Part], record: Term = 0) -> bool:
        """Add a contradiction for each way. The note goes to `record`."""
        label = ("Definition of " + self._name(about.value) if isinstance(about, NamedNode)
                 else "Ruled out")
        return any([self._add("rule_contradictions", label, way, (record, IS_A, NOTHING))
                    for way in ways])

    def _subject(self, about: Any, then: Pattern) -> str:
        """What an axiom is about: the term it is attached to, or else what it concludes."""
        if isinstance(about, NamedNode):
            return about.value
        return str(then[2]) if then[1] == IS_A else then[1]

    @staticmethod
    def _needed(then: Pattern, otherwise: str) -> str:
        """What a rule concludes decides which switch it needs."""
        return ("rule_contradictions" if then[2] == NOTHING
                else "rule_same" if then[1] == SAME else otherwise)

    def _require(self, switch: str) -> None:
        if switch not in self._switches:
            raise _Unused(SWITCHED_OFF)

    def _add(self, needs: str, label: str, part: _Part, then: Pattern, sentence: str = "") -> bool:
        switch = self._needed(then, needs)
        self._require(switch)
        when = tuple(dict.fromkeys(part.when))
        tests = tuple(dict.fromkeys(test for test in part.tests if not _is_settled(test)))
        if any(_is_settled(test) is False for test in part.tests):
            return False
        bound = {term for pattern in when for term in pattern if isinstance(term, int)}
        for comparison, left, right in tests:
            # A variable that only a list or another variable explains gives way to those.
            if comparison in ("=", "IN") and not bound.issuperset(
                    term for term in (left, right) if isinstance(term, int)):
                loose, others = (left, right) if left not in bound else (right, left)
                return any([self._add(needs, label, _put(part, loose, other),
                                      _filled(then, loose, other), sentence)
                            for other in (others if comparison == "IN" else (others,))])
        if not bound.issuperset(term for test in (then, *tests) for term in test
                                if isinstance(term, int)):
            raise _Unused(OTHER)
        if isinstance(then[2], Some):
            self.exists.append(numbered(when, then, tests))
            if len(self.exists) - 1 not in self._certain.used:
                self.unused[EXISTS] += 1
                return False
        self._mark(*part.nodes)
        if then in when or isinstance(then[2], Some):
            return True
        if part.reasons:
            when = self._shortened(when)
        elif len(when) == 1 and not tests and self._is_plain(when[0], then):
            return True
        written = write(label, sentence, when, then, tests, f"the rule {_switch(switch)}")
        if needs == "swrl" or part.reasons or not sentence:
            # What someone wrote about a SWRL rule may not say what it does.
            said = self._wording.sentence(written.rule)
            if part.reasons:
                said = f"{said[:-1]}, because {listed(list(dict.fromkeys(part.reasons)))}."
            written = written._replace(sentence=f"{sentence} {said}".strip())
        known = self.rules.get(written.rule.key)
        # Two axioms can say the same. The words must not depend on which one comes first.
        self.rules[written.rule.key] = min(filter(None, (known, written)), key=lambda one: one[:2])
        return True

    def _shortened(self, when: tuple[Pattern, ...]) -> tuple[Pattern, ...]:
        """Without a class that another one here is a kind of."""
        for pattern in when:
            x, predicate, kind = pattern
            others = tuple(other for other in when if other != pattern)
            if predicate == IS_A and any(
                    other[:2] == (x, IS_A) and kind in self._certain.belongs.get(other[2], ())
                    for other in others):  # type: ignore[call-overload]
                when = others
        return when

    def reason(self, when: tuple[Pattern, ...], subject: Term, link: str, end: str,
               asked: Any) -> str:
        """Such as: every Margherita has topping a Mozzarella, which is a Cheese."""
        said = self._about.get(asked, {})
        fillers = [node.value for name in ("someValuesFrom", "onClass")
                   for node in said.get(OWL + name, ()) if isinstance(node, NamedNode)]
        return self._wording.reason(when, subject, link, end, *fillers)

    def _is_plain(self, when: Pattern, then: Pattern) -> bool:
        """Whether a rule only says that one term is a kind of another, which needs no rule."""
        if when[0] != then[0] or isinstance(when[0], str):
            return False
        if when[1] == then[1] == IS_A and isinstance(when[2], str) and then[2] != NOTHING:
            self._state(when[2], SUBCLASS, str(then[2]))
        elif IS_A not in (when[1], then[1]) and when[2] == then[2] and isinstance(when[2], int):
            self._state(when[1], SUBPROPERTY, then[1])
        else:
            return False
        return True

    def _state(self, one: str, predicate: str, other: str) -> None:
        if one != other:
            self.facts[one, predicate, other] = None

    # Nodes

    def _fresh(self) -> int:
        # Two and up, as 0 and 1 are what an axiom itself is about.
        return next(self._numbers) + 2

    def _mark(self, *nodes: Any) -> None:
        for node in nodes:
            while isinstance(node, (BlankNode, NamedNode)) and node not in self._used:
                self._used.add(node)
                # A list is used as a whole.
                node = next(iter(self._about.get(node, {}).get(RDF + "rest", ())), None)

    def _members_of(self, node: Any) -> list[Any]:
        said = self._about[node]
        return [*said.get(OWL + "members", ()), *said.get(OWL + "distinctMembers", ())]

    def _list(self, node: Any) -> Iterator[Any]:
        seen = set()
        while node != NamedNode(RDF + "nil"):
            said = self._about.get(node, {})
            if node in seen or RDF + "first" not in said or RDF + "rest" not in said:
                raise _Unused(OTHER)
            seen.add(node)
            yield said[RDF + "first"][0]
            node = said[RDF + "rest"][0]

    def _only(self, said: Said, predicate: str) -> Any:
        if len(said.get(predicate, ())) != 1:
            raise _Unused(OTHER)
        return said[predicate][0]

    def _link(self, x: Term, node: Any, y: Term) -> _Part:
        """A link from x to y along a relationship, or back along one that OWL turns around."""
        if not isinstance(node, BlankNode):
            if isinstance(x, tuple):
                raise _Unused(OTHER)
            return _Part(((x, self._relationship(node), y),))
        inner = self._link(y, self._only(self._about[node], OWL + "inverseOf"), x)
        return inner + _Part(nodes=(node,))

    def _class(self, node: Any) -> str:
        return self._declared(node, "class")

    def _relationship(self, node: Any) -> str:
        return self._declared(node, "relationship")

    def _declared(self, node: Any, kind: str) -> str:
        if not isinstance(node, NamedNode) or (
                self._kinds.get(node.value) != kind and node.value != NOTHING):
            raise _Unused(UNKNOWN)
        return node.value

    def _individual(self, node: Any) -> str:
        if not isinstance(node, NamedNode) or node.value in self._kinds or (
                node.value.startswith((RESERVED, OWL, RDF, RDFS, XSD))):
            raise _Unused(UNKNOWN)
        return node.value

    def _individuals(self, head: Any) -> tuple[str, ...]:
        return tuple(dict.fromkeys(self._individual(one) for one in self._list(head)))

    def _end(self, node: Any) -> Term:
        if not isinstance(node, Literal):
            return self._individual(node)
        datatype = node.datatype.value
        plain = datatype in (XSD + "string", RDF + "langString")
        if not plain and not datatype.startswith(XSD):
            raise _Unused(RANGES)
        return node.value, "" if plain else datatype[len(XSD):], node.language or ""

    def _name(self, iri: str) -> str:
        """The label of a term, or of a record if this file names it, or the end of its address."""
        if iri in self._labels:
            return shorten(self._labels[iri])
        for predicate in sorted(LABELS):
            for text in self._about.get(NamedNode(iri), {}).get(predicate, ()):
                if isinstance(text, Literal) and text.value.strip():
                    self._used.add(NamedNode(iri))
                    return shorten(" ".join(text.value.split()))
        last = iri.rstrip("/#").rsplit("#", 1)[-1].rsplit("/", 1)[-1]
        return shorten(unquote(last).replace("_", " ").strip() or "Unnamed")

    def _names(self, iris: Iterable[str]) -> list[str]:
        return [self._name(iri) for iri in iris]


def _named(node: Any) -> str:
    return getattr(node, "value", "")


def _filled(pattern: Pattern, variable: int, term: Any) -> Pattern:
    subject, predicate, target = pattern
    return (term if subject == variable else subject, predicate,
            term if target == variable else target)


def _put(part: _Part, variable: int, term: Any) -> _Part:
    """Put something else in the place of a variable. A test still starts with a variable."""
    tests = []
    for name, left, right in part.tests:
        left, right = (term if one == variable else one for one in (left, right))
        if name != "IN" and not isinstance(left, int):
            left, right = right, left
        tests.append(Test(name, left, right))
    return _Part(tuple(_filled(pattern, variable, term) for pattern in part.when),
                 tuple(tests), part.nodes, part.reasons)


def _is_settled(test: Test) -> bool | None:
    """Whether a test without a variable, or of one with itself, passes. None for any other."""
    comparison, left, right = test
    if comparison == "IN":
        return None if isinstance(left, int) else left in right
    if comparison in ("=", "!=") and (left == right or not isinstance(left, int)):
        return (left == right) == (comparison == "=")
    return None


def _switch(rule: str) -> str:
    return rule.removeprefix("rule_")
