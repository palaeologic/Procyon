"""Find out what follows because something exists, by looking at one typical member of each class.

"Every helper T cell expresses some CD4" leads to no link, because nobody knows which CD4. It is
enough, though, for a definition that asks for just that, such as "whatever expresses some CD4".
What follows for a typical member holds for all of them, as long as each rule only looks along
links, away from its subject. Where else the things at the other end are linked to is unknown.
"""

from collections import defaultdict
from collections.abc import Collection, Iterable, Sequence
from typing import Any

from pyoxigraph import NamedNode

from .derive import Fact, Proof, TooMany
from .owl import IS_A, NOTHING, SAME, Axioms, Case, Certain, Some
from .reasoner import infer
from .rules import Pattern, Rule, Term, identified, numbered
from .terms import DOMAIN, TRANSITIVE, TYPE, Names

# The standard rules that only look along links.
SAFE = frozenset(("rule_subproperty", "rule_subclass", "rule_domain", "rule_equivalent",
                  "rule_transitive"))
# No identifier has a space, so none can be mistaken for one of these.
EXISTS, MEETS, NAMELESS, CASE = "exists ", "meets ", "member ", "case "


class _Study:
    """`cases` are the typical members, each with what makes something such a member."""

    def __init__(self, axioms: Axioms, classes: Collection[str], names: Names) -> None:
        self._axioms = axioms
        self._classes = classes
        self._names = names
        self._nameless: dict[Any, str] = {}
        # The typical member of a class goes by the identifier of the class.
        self.records: list[Fact] = [(kind, TYPE, kind) for kind in sorted(classes)]
        self.cases: dict[str, tuple[tuple[Pattern, ...], Term]] = {
            kind: (((0, IS_A, names.iri(kind)),), 0) for kind in classes}
        self.asked = list(axioms.asked)
        self.rules = [identified(one.rule, names) for one in axioms.rules.values()
                      if _looks_away(one.rule)]
        for i, rule in enumerate(axioms.exists):
            self._add_existing(i, rule)
        for i, node in enumerate(self.asked):
            for way in axioms.conditions(node):
                asks = numbered(way.when, (0, IS_A, IS_A), way.tests)
                if _looks_away(asks):
                    self.rules.append(identified(asks, names)._replace(
                        key=f"{MEETS}{i}", then=(asks.then[0], TYPE, f"{MEETS}{i}")))

    def _add_existing(self, i: int, rule: Rule) -> None:
        subject, link, some = rule.then
        then = subject, self._names.id(link), self._member(some.node)  # type: ignore[union-attr]
        if _looks_away(rule):
            made = identified(rule._replace(then=(subject, link, subject)), self._names)
            self.rules.append(made._replace(key=f"{EXISTS}{i}", then=then))
        if rule.tests or [link for _, link, _ in rule.when] == [IS_A] or (
                rule.when and isinstance(subject, str)):
            return
        # A whole condition in place of a class, or a record that the axiom names.
        case = self._names.id(subject) if isinstance(subject, str) else f"{CASE}{i}"
        self.cases[case] = rule.when, subject

        def typical(term: Any) -> str:
            return (case if term == subject else f"{case} {term}") if isinstance(
                term, int) else self._names.id(term)

        # Nothing that the condition only assumes about a record may be taken for granted.
        self.records += [(typical(start), self._names.id(link), typical(end)) for start, link, end
                         in rule.when if isinstance(start, int) and not isinstance(end, tuple)]
        self.records.append((case, TYPE, f"{CASE}{i}"))
        self.rules.append(Rule(f"{EXISTS}{i}", ((0, TYPE, f"{CASE}{i}"),), (0, *then[1:])))

    def _member(self, node: Any) -> str:
        """The typical member of whatever stands at the end of a link."""
        if isinstance(node, NamedNode) and (kind := self._names.id(node.value)) in self._classes:
            return kind
        if node not in self._nameless:
            self._nameless[node] = key = f"{NAMELESS}{len(self._nameless)}"
            for _, predicate, target in self._axioms.says(node):
                if predicate != SAME:
                    self.records.append((key, self._names.id(predicate), self._member(
                        target.node) if isinstance(target, Some) else self._names.id(target)))
        return self._nameless[node]


def study(axioms: Axioms, ontology: Sequence[Fact], classes: Collection[str], names: Names,
          rules: Collection[str]) -> Certain:
    """`ontology` holds the statements between terms, and `classes` the identifiers of classes."""
    about = _Study(axioms, classes, names)
    records = list(dict.fromkeys(about.records))
    try:
        found = infer(records, ontology, SAFE.intersection(rules), (), about.rules).conclusions
    except TooMany:
        # Then none of this is used, and the summary says so.
        return Certain()
    statements = [*records, *found]

    # What is known without anything that only exists needs no help from here.
    exists: set[Fact] = set()
    for fact in sorted(found, key=lambda fact: found[fact].steps):
        if found[fact].rule.startswith(EXISTS) or any(
                statements[i] in exists for i in found[fact].records):
            exists.add(fact)
    wider: dict[str, set[str]] = defaultdict(set)
    belongs: dict[str, set[str]] = defaultdict(set)
    in_common: dict[str, dict[str, Proof]] = defaultdict(dict)
    for fact in statements:
        case, predicate, target = fact
        if case not in about.cases or predicate != TYPE or target == case:
            continue
        if target in classes:
            if case in classes:
                belongs[names.iri(case)].add(names.iri(target))
            if fact not in exists:
                wider[case].add(target)
        if fact in exists and (target.startswith(MEETS) or found[fact].rule == "rule_domain" and (
                ontology[found[fact].ontology[-1]][1] == DOMAIN)):
            in_common[target][case] = found[fact]

    def broadest(cases: Collection[str]) -> Iterable[str]:
        """Without those that have it from a broader class."""
        return (case for case in cases if not any(
            other in cases and (case not in wider[other] or other < case) for other in wider[case]))

    meets: dict[Any, list[Case]] = defaultdict(list)
    starts: list[tuple[str, str, Case]] = []
    behind: list[Proof] = []
    for target, proofs in in_common.items():
        for case in broadest(proofs):
            behind.append(proofs[case])
            _, link, end = statements[proofs[case].records[0]]
            node = about.asked[int(target[len(MEETS):])] if target.startswith(MEETS) else None
            when, subject = about.cases[case]
            made = Case(when, subject, axioms.reason(
                when, subject, names.iri(link), names.iri(end) if end in classes else "", node))
            if node is None:
                definition = ontology[proofs[case].ontology[-1]]
                starts.append((names.iri(definition[0]), names.iri(target), made))
            else:
                meets[node].append(made)
    used: set[int] = set()
    seen: set[int] = set()
    while behind:
        proof = behind.pop()
        if proof.rule.startswith(EXISTS):
            used.add(int(proof.rule[len(EXISTS):]))
        fresh = {i for i in proof.records if i >= len(records)} - seen
        seen |= fresh
        behind += [found[statements[i]] for i in fresh]
    return Certain(meets, starts, belongs, used, {
        names.iri(link) for link, _, kind in ontology if kind == TRANSITIVE})


def _looks_away(rule: Rule) -> bool:
    """Whether every link in a rule leads away from its subject, each time to something else."""
    subject, predicate, target = rule.then
    if rule.tests or predicate == SAME or target == NOTHING:
        return False
    if not isinstance(subject, int):
        return not rule.when
    links = [(start, end) for start, predicate, end in rule.when
             if predicate != IS_A and isinstance(end, int)]
    variables = {subject, *(term for start, _, end in rule.when for term in (start, end)
                            if isinstance(term, int))}
    reached = {subject}
    while more := {end for start, end in links if start in reached} - reached:
        reached |= more
    return reached == variables and len(links) == len(variables) - 1
