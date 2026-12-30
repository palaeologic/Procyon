"""Work out conclusions from one record graph and one ontology, each with its proof.

`infer` knows nothing about files or releases, so a host can call it inside its own pipeline.
It only ever sees one record graph, so no conclusion can combine two audiences.
"""

from collections import Counter, defaultdict
from collections.abc import Collection, Iterable, Iterator, Sequence
from hashlib import sha256
from typing import NamedTuple

from .terms import CHAIN, DOMAIN, RANGE, SUBCLASS, SUBPROPERTY, TYPE

VERSION = "1.0"
LONGEST_CHAIN = 4

Fact = tuple[str, str, str]
Path = tuple[int, ...]
Links = dict[str, list[tuple[str, int]]]


class Proof(NamedTuple):
    rule: str
    # Positions in the two sequences of facts given to `infer`, in reading order.
    records: Path
    ontology: Path


class Inference(NamedTuple):
    conclusions: dict[Fact, Proof]
    # Records with a chain that goes on beyond the longest one calculated.
    unfinished: set[str]


def infer(records: Sequence[Fact], ontology: Sequence[Fact],
          rules: Collection[str]) -> Inference:
    """Apply the rules in order of precedence. A recorded fact is never concluded again."""
    recorded = set(records)
    # Identifier order decides between equally short proofs, whatever order the facts came in.
    order = sorted(range(len(records)), key=records.__getitem__)
    conclusions: dict[Fact, Proof] = {}
    unfinished: set[str] = set()

    for rule, candidates in _single_link_rules(records, order, ontology).items():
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
    return Inference(conclusions, unfinished)


def fingerprint(conclusion: Fact, proof: Proof, records: Sequence[Fact], ontology: Sequence[Fact],
                records_graph: str, ontology_graph: str, mapping: str) -> str:
    """SHA-256 of the explanation as text. Each graph is given as `<id>@<version>`."""
    lines = ["procyon-proof 1", f"reasoner {VERSION}", f"mapping {mapping}", f"rule {proof.rule}",
             "conclusion " + " ".join(conclusion)]
    lines += [f"premise {records_graph} " + " ".join(records[i]) for i in proof.records]
    lines += [f"premise {ontology_graph} " + " ".join(ontology[i]) for i in proof.ontology]
    return sha256("\n".join(lines).encode()).hexdigest()


def broader(ontology: Sequence[Fact], predicate: str) -> dict[str, dict[str, Path]]:
    """For each term, every broader term with the shortest steps that lead there."""
    steps = _links(ontology, _in_order(ontology), predicate)
    return {start: _reach(steps, start, len(steps) + 1)[0] for start in steps}


def _single_link_rules(
    records: Sequence[Fact], order: Sequence[int], ontology: Sequence[Fact],
) -> dict[str, Iterator[tuple[Fact, int, Path]]]:
    """Candidates of the four rules that need one record fact: conclusion, fact, definitions."""
    relationships = broader(ontology, SUBPROPERTY)
    classes = broader(ontology, SUBCLASS)
    starts = _classes_of_links(ontology, DOMAIN, relationships, classes)
    ends = _classes_of_links(ontology, RANGE, relationships, classes)

    def links() -> Iterator[tuple[int, str, str, str]]:
        for i in order:
            subject, predicate, target = records[i]
            if predicate != TYPE:
                yield i, subject, predicate, target

    return {
        "rule_subproperty": (
            ((subject, wider, target), i, path) for i, subject, predicate, target in links()
            for wider, path in relationships.get(predicate, {}).items()),
        "rule_subclass": (
            ((records[i][0], TYPE, wider), i, path) for i in order if records[i][1] == TYPE
            for wider, path in classes.get(records[i][2], {}).items()),
        "rule_domain": (
            ((subject, TYPE, kind), i, path) for i, subject, predicate, _ in links()
            for kind, path in starts.get(predicate, {}).items()),
        "rule_range": (
            ((target, TYPE, kind), i, path) for i, _, predicate, target in links()
            for kind, path in ends.get(predicate, {}).items()),
    }


def _classes_of_links(
    ontology: Sequence[Fact], side: str, relationships: dict[str, dict[str, Path]],
    classes: dict[str, dict[str, Path]],
) -> dict[str, dict[str, Path]]:
    """For each relationship, the classes at one side of its links and the best way to each."""
    stated = _links(ontology, _in_order(ontology), side)
    result: dict[str, dict[str, Path]] = {}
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


def _links(facts: Sequence[Fact], order: Iterable[int], predicate: str) -> Links:
    links: Links = defaultdict(list)
    for i in order:
        if facts[i][1] == predicate:
            links[facts[i][0]].append((facts[i][2], i))
    return dict(links)


def _in_order(facts: Sequence[Fact]) -> list[int]:
    return sorted(range(len(facts)), key=facts.__getitem__)


def _rank(facts: Sequence[Fact], path: Path) -> tuple[int, list[Fact]]:
    return len(path), [facts[i] for i in path]
