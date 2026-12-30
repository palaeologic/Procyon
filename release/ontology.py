"""Read an ontology graph. What Explorer can't show is left out and counted."""

from collections.abc import Callable, Collection, Iterable, Mapping

from pyoxigraph import NamedNode, Triple

from .content import Content
from .errors import Problems
from .owl import Axioms
from .rules import Reader, Rule, WrittenRule, identified
from .terms import (
    CHAIN, CHARACTERISTICS, COMMON, CONCLUDES, DCTERMS, DIFFERENT, DISJOINT, DISJOINT_PROPERTY,
    DOMAIN, EQUIVALENT_CLASS, EQUIVALENT_PROPERTY, INVERSE, NEEDS, NOTHING, OTHER_NAME, OWL,
    PROCYON, PROV, RANGE, RDF, RDFS, RESERVED, RULES, SAME, SAME_BY_RULE, SCHEMA, STANDARD,
    STANDARD_IRIS, SUBCLASS, SUBPROPERTY, TYPE, XSD, Names)
from .text import DESCRIPTIONS, LABELS, plain_text
from .typical import study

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
    INVERSE: ("relationship", "relationship"),
    EQUIVALENT_CLASS: ("class", "class"),
    EQUIVALENT_PROPERTY: ("relationship", "relationship"),
    DISJOINT: ("class", "class"),
    DISJOINT_PROPERTY: ("relationship", "relationship"),
}
# Declared whenever they are switched on. Others are declared once the ontology needs them.
ALWAYS_DECLARED = RULES.keys() - NEEDS.values() | {"rule_contradictions"}

# Gives rules that aren't in OWL, once it is known what each term is.
OwnRules = Callable[[Mapping[str, str]], Iterable[WrittenRule]]


class Ontology:
    """`content` for release, plus what record graphs need in order to be read against it."""

    def __init__(self, content: Content, own_rules: list[Rule], left_out: int,
                 unused: dict[str, int]) -> None:
        self.content = content
        # How many statements have no effect, and what those in OWL would have said, by kind.
        self.left_out = left_out
        self.unused = unused
        self.classes = {key for key, kind in content.categories.items()
                        if kind == "class" and key not in CHARACTERISTICS}
        self.relationships = {
            key for key, kind in content.categories.items()
            if kind == "relationship" and key not in SCHEMA and key != TYPE}
        # What to reason with. The standard rules are those that the graph declares, so a
        # released graph always leads to the same conclusions again.
        self.rules = RULES.keys() & content.labels.keys()
        self.own_rules = own_rules


def read_ontology(name: str, statements: Collection[Triple], names: Names,
                  rules: Collection[str], own: OwnRules = lambda kinds: ()) -> Ontology:
    """Read distinct statements. `rules` are switched on, and `own` gives more of them."""
    problems = Problems()
    content = Content()
    declared = _categories(name, statements, problems)
    known = declared | {term.iri: "relationship" for key, term in COMMON.items() if key != TYPE}
    if "rule_contradictions" in rules:
        known[STANDARD[DIFFERENT].iri] = "relationship"
    rest = []
    for statement in statements:
        subject, predicate, target = statement
        iri = subject.value if isinstance(subject, NamedNode) else ""
        if predicate.value == RDF + "type":
            used = declared.get(iri) is not None and (
                getattr(target, "value", "") in CATEGORIES
                or _characterise(content, declared, iri, target, names, rules))
        elif predicate.value in LABELS or predicate.value in DESCRIPTIONS:
            used = iri in declared
            if used:
                is_label = predicate.value in LABELS
                texts = content.labels if is_label else content.descriptions
                plain_text(name, texts, names.id(iri), target, problems)
        else:
            used = _relate(content, known, iri, predicate.value, target, names, rules)
        if not used:
            rest.append(statement)
    content.categories = {names.id(iri): category for iri, category in declared.items()}
    attributes = _attributes(content, statements, names)
    labels = {iri: content.labels[names.id(iri)] for iri in declared
              if names.id(iri) in content.labels}
    axioms = Axioms(rest, known, labels, attributes, rules)
    stated = {(names.id(one), key, names.id(other)) for one, key, other in axioms.facts}
    content.facts += stated.difference(content.facts)
    if axioms.exists:
        classes = {key for key, kind in content.categories.items() if kind == "class"}
        certain = study(axioms, content.facts, classes, names, rules)
        if certain.meets or certain.starts:
            axioms = Axioms(rest, known, labels, attributes, rules, certain)
    # The words that people give a rule count more than those made from an axiom.
    written = axioms.rules | {
        one.rule.key: one for one in own(known | dict.fromkeys(attributes, "attribute"))}
    own_rules = [_add_rule(content, one, names) for one in written.values()]
    problems.add(name, "definition without a label",
                 len(content.categories.keys() - content.labels.keys()))
    problems.add(name, "identifier shared by two IRIs", names.collisions)
    problems.stop_if_any()
    _declare_standard(content, rules)
    content.arrange()
    return Ontology(content, own_rules, axioms.left_out, dict(axioms.unused))


def enabled_rules(statements: Iterable[Triple]) -> set[str]:
    """The rules that a released ontology graph declares."""
    plans = {subject.value for subject, predicate, target in statements
             if predicate.value == RDF + "type" and target == NamedNode(PROV + "Plan")}
    return {key for key, term in RULES.items() if term.iri in plans}


def released_rules(name: str, statements: Iterable[Triple]) -> list[WrittenRule]:
    """The rules that a released ontology graph holds as text."""
    words: dict[str, dict[str, str]] = {}
    for subject, predicate, target in statements:
        if isinstance(subject, NamedNode) and subject.value.startswith(RESERVED + "rule:"):
            words.setdefault(subject.value, {})[predicate.value] = getattr(target, "value", "")
    return [WrittenRule(
        about.get(RDFS + "label", ""), about.get(DCTERMS + "description", ""),
        Reader(name, about.get(PROCYON + "ruleText", "")).one_rule()._replace(key=iri))
        for iri, about in words.items()]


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


def _attributes(content: Content, statements: Iterable[Triple], names: Names) -> dict[str, str]:
    """The relationships that lead to values, each with its datatype if there is only one."""
    found = {subject.value: "" for subject, predicate, target in statements
             if predicate.value == RDF + "type" and isinstance(subject, NamedNode)
             and target == NamedNode(OWL + "DatatypeProperty")}
    found |= {names.iri(key): datatype for key, predicate, datatype, *_ in content.values
              if predicate == RANGE}
    return found | {STANDARD[OTHER_NAME].iri: "string"}


def _characterise(content: Content, declared: dict[str, str], iri: str, target: object,
                  names: Names, rules: Collection[str]) -> bool:
    """Take in that a relationship is transitive, symmetric and so on."""
    kind = STANDARD_IRIS.get(getattr(target, "value", ""))
    if kind not in CHARACTERISTICS or declared[iri] != "relationship" or NEEDS[kind] not in rules:
        return False
    content.facts.append((names.id(iri), TYPE, kind))
    return True


def _add_rule(content: Content, written: WrittenRule, names: Names) -> Rule:
    """Declare a rule that isn't a standard one, and give it the form the reasoner needs."""
    rule = identified(written.rule, names)
    content.rules[rule.key] = written
    content.labels[rule.key] = written.label
    content.descriptions[rule.key] = written.sentence
    content.categories[rule.key] = "rule"
    _, predicate, target = rule.then
    if target != NOTHING:
        # This leads readers from a class or relationship to what it takes to get it.
        concluded = str(target) if predicate == TYPE else predicate
        content.facts.append((rule.key, CONCLUDES, concluded))
    return rule


def _relate(content: Content, known: dict[str, str], iri: str, predicate: str,
            target: object, names: Names, rules: Collection[str]) -> bool:
    key = STANDARD_IRIS.get(predicate)
    if key not in ENDS or not isinstance(target, NamedNode):
        return False
    if key in NEEDS and NEEDS[key] not in rules:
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
    used.update(target for _, _, target in content.facts if target in CHARACTERISTICS)
    used.update(COMMON)
    needed = ALWAYS_DECLARED | {NEEDS[key] for key in used if key in NEEDS}
    used.update(needed.intersection(rules))
    if "rule_contradictions" in used:
        used.add(DIFFERENT)
    for key, term in STANDARD.items():
        if key in used:
            content.labels[key] = term.label
            content.descriptions[key] = term.description
            content.categories[key] = ("rule" if key in RULES else "class"
                                       if key in CHARACTERISTICS else "relationship")
    if "rule_same" in used:
        content.descriptions[SAME] = SAME_BY_RULE
