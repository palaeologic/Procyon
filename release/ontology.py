"""Read an ontology graph. What Explorer can't show is left out and counted."""

from collections.abc import Collection, Iterable

from pyoxigraph import NamedNode, Triple

from .content import Content
from .errors import Problems
from .terms import (
    CHAIN, COMMON, DOMAIN, OWL, PROV, RANGE, RDF, RDFS, RESERVED, RULES, SCHEMA, STANDARD,
    STANDARD_IRIS, SUBCLASS, SUBPROPERTY, TYPE, XSD, Names)
from .text import DESCRIPTIONS, LABELS, plain_text

CATEGORIES = {
    RDFS + "Class": "class",
    OWL + "Class": "class",
    RDF + "Property": "relationship",
    OWL + "ObjectProperty": "relationship",
    OWL + "DatatypeProperty": "relationship",
}
# What the two ends of each statement between definitions must be.
ENDS = {
    SUBCLASS: ("class", "class"),
    SUBPROPERTY: ("relationship", "relationship"),
    DOMAIN: ("relationship", "class"),
    RANGE: ("relationship", "class"),
    CHAIN: ("relationship", "relationship"),
}


class Ontology:
    """`content` for release, plus what record graphs need in order to be read against it."""

    def __init__(self, content: Content, left_out: int) -> None:
        self.content = content
        self.left_out = left_out
        self.classes = {key for key, kind in content.categories.items() if kind == "class"}
        self.relationships = {
            key for key, kind in content.categories.items()
            if kind == "relationship" and key not in SCHEMA and key != TYPE}


def read_ontology(name: str, statements: Collection[Triple], names: Names,
                  rules: Collection[str]) -> Ontology:
    """Read distinct statements. `rules` are the ones to declare as switched on."""
    problems = Problems()
    content = Content()
    own = _categories(name, statements, problems)
    known = own | {term.iri: "relationship" for key, term in COMMON.items() if key != TYPE}
    left_out = 0
    for subject, predicate, target in statements:
        iri = subject.value if isinstance(subject, NamedNode) else ""
        if predicate.value == RDF + "type":
            used = iri in own and getattr(target, "value", "") in CATEGORIES
        elif predicate.value in LABELS or predicate.value in DESCRIPTIONS:
            used = iri in own
            if used:
                is_label = predicate.value in LABELS
                texts = content.labels if is_label else content.descriptions
                plain_text(name, texts, names.id(iri), target, problems)
        else:
            used = _relate(content, known, iri, predicate.value, target, names)
        left_out += not used
    content.categories = {names.id(iri): category for iri, category in own.items()}
    problems.add(name, "definition without a label",
                 len(content.categories.keys() - content.labels.keys()))
    problems.add(name, "identifier shared by two IRIs", names.collisions)
    problems.stop_if_any()
    _declare_standard(content, rules)
    content.arrange()
    return Ontology(content, left_out)


def enabled_rules(statements: Iterable[Triple]) -> set[str]:
    """The rules that a released ontology graph declares."""
    plans = {subject.value for subject, predicate, target in statements
             if predicate.value == RDF + "type" and target == NamedNode(PROV + "Plan")}
    return {key for key, term in RULES.items() if term.iri in plans}


def _categories(name: str, statements: Iterable[Triple], problems: Problems) -> dict[str, str]:
    found: dict[str, str] = {}
    for subject, predicate, target in statements:
        if predicate.value != RDF + "type" or not isinstance(subject, NamedNode):
            continue
        category = CATEGORIES.get(getattr(target, "value", ""))
        # The standard terms have fixed wording, so an ontology can't redefine them.
        if category is None or subject.value in STANDARD_IRIS:
            continue
        if subject.value.startswith(RESERVED):
            problems.add(name, "reserved IRI")
        if found.setdefault(subject.value, category) != category:
            problems.add(name, "both a class and a relationship")
    return found


def _relate(content: Content, known: dict[str, str], iri: str, predicate: str,
            target: object, names: Names) -> bool:
    key = STANDARD_IRIS.get(predicate)
    if key not in ENDS or not isinstance(target, NamedNode):
        return False
    start, end = ENDS[key]
    if known.get(iri) != start:
        return False
    if key == RANGE and target.value.startswith(XSD):
        content.values.append((names.id(iri), key, target.value[len(XSD):], "", ""))
        return True
    if known.get(target.value) != end:
        return False
    content.facts.append((names.id(iri), key, names.id(target.value)))
    return True


def _declare_standard(content: Content, rules: Collection[str]) -> None:
    used = {predicate for _, predicate, *_ in [*content.facts, *content.values]}
    for key, term in STANDARD.items():
        if key in used or key in COMMON or key in rules:
            content.labels[key] = term.label
            content.descriptions[key] = term.description
            content.categories[key] = "rule" if key in RULES else "relationship"
