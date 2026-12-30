"""Work out conclusions from one record graph and one ontology, each with its proof.

`infer` knows nothing about files or releases, so a host can call it inside its own pipeline.
It only ever sees one record graph, so no conclusion can combine two audiences.
"""

from collections import Counter, defaultdict
from collections.abc import Collection, Iterable, Iterator, Sequence
from hashlib import sha256
from itertools import chain
from typing import NamedTuple

from .derive import Candidate, Derivation, Fact, Path, Proof, TooMany, Value, uncollected
from .rules import Pattern, Rule
from .terms import (
    ASYMMETRIC, CHAIN, DIFFERENT, DISJOINT, DISJOINT_PROPERTY, DOMAIN, EQUIVALENT_CLASS,
    EQUIVALENT_PROPERTY, FUNCTIONAL, INVERSE, INVERSE_FUNCTIONAL, IRREFLEXIVE, NOTHING, RANGE,
    SAME, SUBCLASS, SUBPROPERTY, SYMMETRIC, TRANSITIVE, TYPE)

__all__ = ["Fact", "Inference", "Proof", "Rule", "TooMany", "Value", "VERSION", "broader",
           "fingerprint", "infer"]

VERSION = "1.0"
LONGEST_CHAIN = 4

Links = dict[str, list[tuple[str, int]]]
Ways = dict[str, dict[str, Path]]


class Inference(NamedTuple):
    conclusions: dict[Fact, Proof]
    # Records with a chain that goes on beyond the longest one calculated.
    unfinished: set[str]
    # Records about which more would follow, but only with an explanation that is too long.
    cut_short: set[str]
    # Records about which not everything can be true, with the rule and the statements that show it.
    contradictions: list[tuple[str, Proof]]


# With only these rules, every proof rests on recorded facts alone.
ONE_STEP = frozenset(("rule_subproperty", "rule_subclass", "rule_domain", "rule_range",
                      "rule_chain"))


def infer(records: Sequence[Fact], ontology: Sequence[Fact], rules: Collection[str],
          values: Sequence[Value] = (), own: Collection[Rule] = (),
          described: Collection[str] | None = None) -> Inference:
    """Apply the rules in order of precedence. A recorded fact is never concluded again.

    `rules` switches standard rules on, and `own` adds others. `described` holds the records that
    this graph describes, because no conclusion may mention another one.
    """
    ways = _Ways(ontology)
    conclusions, unfinished = _from_records(records, ontology, ways, rules)
    if not own and ONE_STEP.issuperset(rules):
        return Inference(conclusions, unfinished, set(), [])

    def direct(facts: Sequence[Fact]) -> Iterator[Candidate]:
        for rule, candidates in _single_link_rules(facts, range(len(facts)), ways).items():
            if rule in rules:
                yield from ((fact, rule, (facts[i],), path) for fact, i, path in candidates)

    from_values: Iterable[Candidate] = () if "rule_attribute" not in rules else (
        ((value[0], TYPE, kind), "rule_attribute", (value,), path)
        for value in values for kind, path in ways.starts.get(value[1], {}).items())
    derivation = Derivation(records, values, ontology, [
        *_standard(ontology, rules),
        *(rule for rule in own if described is None or _mentions_only(rule, described))],
        direct, "rule_contradictions" in rules)
    with uncollected():
        derivation.run(conclusions, from_values)
        conclusions, cut_short, contradictions = derivation.result()
    return Inference(conclusions, unfinished, cut_short, contradictions)


def fingerprint(conclusion: Fact, rule: str, premises: Iterable[str], mapping: str) -> str:
    """SHA-256 of the explanation as text, which docs/release.md shows. Each premise is a line."""
    lines = ["procyon-proof 1", f"reasoner {VERSION}", f"mapping {mapping}", f"rule {rule}",
             "conclusion " + " ".join(conclusion), *premises]
    return sha256("\n".join(lines).encode()).hexdigest()


def broader(ontology: Sequence[Fact], predicate: str, equivalent: str = "") -> Ways:
    """For each term, every broader term with the shortest steps that lead there.

    From a term that means the same as another it is one step in either direction.
    """
    steps = _links(ontology, _in_order(ontology), predicate, equivalent)
    return {start: _reach(steps, start, len(steps) + 1)[0] for start in steps}


class _Ways:
    """Where each class and relationship leads by "kind of" steps between definitions alone."""

    def __init__(self, ontology: Sequence[Fact]) -> None:
        self.relationships = relationships = broader(ontology, SUBPROPERTY)
        self.classes = classes = broader(ontology, SUBCLASS)
        # The ways that also lead over two terms that mean the same.
        self.same_relationships: Ways = {}
        self.same_classes: Ways = {}
        same = {i for i, (_, predicate, _) in enumerate(ontology)
                if predicate in (EQUIVALENT_CLASS, EQUIVALENT_PROPERTY)}
        if same:
            relationships = broader(ontology, SUBPROPERTY, EQUIVALENT_PROPERTY)
            classes = broader(ontology, SUBCLASS, EQUIVALENT_CLASS)
            self.same_relationships, self.same_classes = (
                {start: {end: path for end, path in ends.items() if not same.isdisjoint(path)}
                 for start, ends in ways.items()} for ways in (relationships, classes))
        self.starts = _classes_of_links(ontology, DOMAIN, relationships, classes)
        self.ends = _classes_of_links(ontology, RANGE, relationships, classes)


def _from_records(records: Sequence[Fact], ontology: Sequence[Fact], ways: _Ways,
                  rules: Collection[str]) -> tuple[dict[Fact, Proof], set[str]]:
    """What follows from recorded facts by the rules that need no other conditions."""
    recorded = set(records)
    # Identifier order decides between equally short proofs, whatever order the facts came in.
    order = sorted(range(len(records)), key=records.__getitem__)
    conclusions: dict[Fact, Proof] = {}
    unfinished: set[str] = set()

    for rule, candidates in _single_link_rules(records, order, ways).items():
        if rule not in rules:
            continue
        found: dict[Fact, Proof] = {}
        for fact, position, path in candidates:
            if fact in recorded or fact in conclusions:
                continue
            # Candidates come in identifier order, so only a shorter proof replaces one.
            if fact not in found or len(path) < len(found[fact].ontology):
                found[fact] = Proof(rule, (position,), path)
        conclusions.update(found)
    if "rule_chain" in rules:
        chains, unfinished = _chains(records, order, ontology)
        for fact, proof in chains.items():
            if fact not in recorded:
                conclusions.setdefault(fact, proof)
    return conclusions, unfinished


def _single_link_rules(facts: Sequence[Fact], order: Sequence[int],
                       ways: _Ways) -> dict[str, Iterator[tuple[Fact, int, Path]]]:
    """Candidates of the rules that need one fact: conclusion, place of the fact, definitions."""

    def links() -> Iterator[tuple[int, str, str, str]]:
        for i in order:
            subject, predicate, target = facts[i]
            if predicate != TYPE:
                yield i, subject, predicate, target

    def wider_links(ways: Ways) -> Iterator[tuple[Fact, int, Path]]:
        return (((subject, wider, target), i, path) for i, subject, predicate, target in links()
                for wider, path in ways.get(predicate, {}).items())

    def wider_classes(ways: Ways) -> Iterator[tuple[Fact, int, Path]]:
        return (((facts[i][0], TYPE, wider), i, path) for i in order if facts[i][1] == TYPE
                for wider, path in ways.get(facts[i][2], {}).items())

    return {
        "rule_subproperty": wider_links(ways.relationships),
        "rule_subclass": wider_classes(ways.classes),
        "rule_domain": (
            ((subject, TYPE, kind), i, path) for i, subject, predicate, _ in links()
            for kind, path in ways.starts.get(predicate, {}).items()),
        "rule_range": (
            ((target, TYPE, kind), i, path) for i, _, predicate, target in links()
            for kind, path in ways.ends.get(predicate, {}).items()),
        "rule_equivalent": chain(
            wider_links(ways.same_relationships), wider_classes(ways.same_classes)),
    }


def _classes_of_links(ontology: Sequence[Fact], side: str, relationships: Ways,
                      classes: Ways) -> Ways:
    """For each relationship, the classes at one side of its links and the best way to each."""
    stated = _links(ontology, _in_order(ontology), side)
    result: Ways = {}
    for relationship in {*relationships, *stated}:
        best: dict[str, Path] = {}
        for wider, up in {relationship: (), **relationships.get(relationship, {})}.items():
            for kind, i in stated.get(wider, ()):
                for final, on in {kind: (), **classes.get(kind, {})}.items():
                    path = (*up, i, *on)
                    if final not in best or (_rank(ontology, path)
                                             < _rank(ontology, best[final])):
                        best[final] = path
        result[relationship] = best
    return result


def _chains(records: Sequence[Fact], order: Sequence[int],
            ontology: Sequence[Fact]) -> tuple[dict[Fact, Proof], set[str]]:
    found: dict[Fact, Proof] = {}
    unfinished: set[str] = set()

    def rank(proof: Proof) -> tuple:
        return (len(proof.records), [records[i] for i in proof.records],
                [ontology[i] for i in proof.ontology])

    for definition in _in_order(ontology):
        summary, predicate, step = ontology[definition]
        if predicate != CHAIN:
            continue
        links = _links(records, order, step)
        arriving = Counter(target for targets in links.values() for target, _ in targets)
        for start in links:
            reached, more = _reach(links, start, LONGEST_CHAIN)
            if more:
                unfinished.add(start)
            for target, path in reached.items():
                if len(path) == 1:
                    # A single link is no chain, but a longer way round may exist beside it.
                    if arriving[target] < 2:
                        continue
                    around = _reach(links, start, LONGEST_CHAIN, avoid=target)[0]
                    if target not in around:
                        continue
                    path = around[target]
                fact, proof = (start, summary, target), Proof("rule_chain", path, (definition,))
                if fact not in found or rank(proof) < rank(found[fact]):
                    found[fact] = proof
    return found, unfinished


def _reach(links: Links, start: str, longest: int,
           avoid: str | None = None) -> tuple[dict[str, Path], bool]:
    """Everything within `longest` links of `start`, and whether there is more beyond.

    Levels are walked in identifier order, so the first way found to each record is the
    shortest and, among those, the first in identifier order. No record is visited twice, so
    cycles end. `avoid` leaves out the direct link from `start` to that record.
    """
    found: dict[str, Path] = {}
    level: list[tuple[str, Path]] = [(start, ())]
    for _ in range(longest):
        if not level:
            break
        following = []
        for node, path in level:
            for target, i in links.get(node, ()):
                if target == start or target in found or (node == start and target == avoid):
                    continue
                found[target] = (*path, i)
                following.append((target, found[target]))
        level = following
    beyond = any(target != start and target not in found
                 for node, _ in level for target, _ in links.get(node, ()))
    return found, beyond


def _links(facts: Sequence[Fact], order: Iterable[int], predicate: str,
           both_ways: str = "") -> Links:
    links: Links = defaultdict(list)
    for i in order:
        subject, stated, target = facts[i]
        if stated == predicate or stated == both_ways:
            links[subject].append((target, i))
        if stated == both_ways:
            links[target].append((subject, i))
    return dict(links)


def _in_order(facts: Sequence[Fact]) -> list[int]:
    return sorted(range(len(facts)), key=facts.__getitem__)


def _rank(facts: Sequence[Fact], path: Path) -> tuple[int, list[Fact]]:
    return len(path), [facts[i] for i in path]


P, Q = "subject of the statement", "object of the statement"
# What the ontology says by one statement about P, or about P and Q, written as rules.
MEANINGS: dict[str, tuple[tuple[str, tuple[Pattern, ...], Pattern], ...]] = {
    INVERSE: (("rule_inverse", ((0, P, 1),), (1, Q, 0)),
              ("rule_inverse", ((0, Q, 1),), (1, P, 0))),
    SYMMETRIC: (("rule_symmetric", ((0, P, 1),), (1, P, 0)),),
    TRANSITIVE: (("rule_transitive", ((0, P, 1), (1, P, 2)), (0, P, 2)),),
    FUNCTIONAL: (("rule_functional", ((0, P, 1), (0, P, 2)), (1, SAME, 2)),),
    INVERSE_FUNCTIONAL: (("rule_inversefunctional", ((0, P, 2), (1, P, 2)), (0, SAME, 1)),),
    DISJOINT: (("rule_contradictions", ((0, TYPE, P), (0, TYPE, Q)), (0, TYPE, NOTHING)),),
    DISJOINT_PROPERTY: (("rule_contradictions", ((0, P, 1), (0, Q, 1)), (0, TYPE, NOTHING)),),
    ASYMMETRIC: (("rule_contradictions", ((0, P, 1), (1, P, 0)), (0, TYPE, NOTHING)),),
    IRREFLEXIVE: (("rule_contradictions", ((0, P, 0),), (0, TYPE, NOTHING)),),
}
# What "Same as" and "Different from" mean, whatever an ontology says.
ALWAYS = (
    Rule("rule_same", ((0, SAME, 1),), (1, SAME, 0)),
    Rule("rule_same", ((0, SAME, 1), (1, SAME, 2)), (0, SAME, 2)),
    Rule("rule_contradictions", ((0, SAME, 1), (0, DIFFERENT, 1)), (0, TYPE, NOTHING)),
    Rule("rule_contradictions", ((0, SAME, 1), (1, DIFFERENT, 0)), (0, TYPE, NOTHING)),
)


def _standard(ontology: Sequence[Fact], rules: Collection[str]) -> Iterator[Rule]:
    """The standard rules as they apply to the relationships and classes of this ontology."""
    for i, (subject, predicate, target) in enumerate(ontology):
        names = {P: subject, Q: target}
        for key, when, then in MEANINGS.get(target if predicate == TYPE else predicate, ()):
            if key in rules:
                yield Rule(key, tuple(_named(pattern, names) for pattern in when),
                           _named(then, names), (), (i,))
    yield from (rule for rule in ALWAYS if rule.key in rules)


def _named(pattern: Pattern, names: dict[str, str]) -> Pattern:
    subject, predicate, target = pattern
    return subject, names.get(predicate, predicate), names.get(target, target)  # type: ignore


def _mentions_only(rule: Rule, described: Collection[str]) -> bool:
    """Whether the conclusion names no record that this graph doesn't describe."""
    subject, predicate, target = rule.then
    named = (subject,) if predicate == TYPE else (subject, target)
    return all(not isinstance(term, str) or term in described for term in named)
