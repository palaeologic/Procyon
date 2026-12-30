"""What rules and contradictions say, in plain words made from the labels of the ontology."""

from collections.abc import Callable, Collection, Iterable, Sequence
import re
from typing import Any

from .derive import Fact, Statement
from .rules import NUMBERS, Pattern, Rule
from .terms import (
    ASYMMETRIC, DISJOINT, DISJOINT_PROPERTY, IRREFLEXIVE, OWL, RDF, TYPE)

IS_A = RDF + "type"
NOTHING = OWL + "Nothing"
VERBS = {OWL + "sameAs": "is the same as", OWL + "differentFrom": "is different from"}
SIZES = {"=": "{}", "!=": "other than {}", "<": "below {}", "<=": "of {} or less",
         ">": "above {}", ">=": "of {} or more"}
# The sound decides: a unit, a urine sample and a UV lamp, but an uninfected cell, an NK cell and
# an mRNA. Capitals count as spelled out, unless a vowel makes them a word, as in MAIT.
AN = re.compile(r"(?!eu|one\b|ubi|uni(?!n|mm|mp|de)|ur[aeio]|us[aeu]|ut[eio]|(?-i:U[A-Z]))[aeiou8]"
                r"|(?-i:[FHLMNRSX](?![AEIOU])[A-Z\d]|mRNA)", re.IGNORECASE)
# Labels such as "part of", "located in", "adjacent to" and "in taxon" leave out an "is".
# A word that ends with an "s" is most likely a verb, as in "regulates activity of".
NO_VERB = re.compile(r"(in|on|at) .*|(\S*ly )*\S*ed (by|from|in|on|to|with)\b.*"
                     r"|\S*(al|ar|ent|or|ous) to|(?!.*[^\sous]s\b).* of", re.IGNORECASE)
MOST_NAMES = 12
MOST_LETTERS = 2000


def shorten(text: str, length: int = 80) -> str:
    return text if len(text) <= length else text[:length - 1].rstrip() + "…"


def listed(names: Sequence[str], last: str = "and") -> str:
    """A, B and C. A long list ends with how many more there are."""
    if len(names) > MOST_NAMES:
        names = [*names[:MOST_NAMES], f"{len(names) - MOST_NAMES} more"]
    return f"{', '.join(names[:-1])} {last} {names[-1]}" if len(names) > 1 else "".join(names)


def an(name: str) -> str:
    return f"{'an' if AN.match(name) else 'a'} {name}"


class Wording:
    """`name` gives the label of an IRI, and `attributes` are the relationships with values."""

    def __init__(self, name: Callable[[str], str], attributes: Collection[str]) -> None:
        self._name = name
        self._attributes = attributes

    def sentence(self, rule: Rule) -> str:
        """The rule as one sentence, such as: Whatever is a T cell and expresses CD4 is a Cell."""
        return self._about_one_thing(rule) or self._about_several(rule)

    def _about_one_thing(self, rule: Rule) -> str | None:
        """The shorter form, for a rule about one thing and what it is linked to directly."""
        subject, predicate, target = rule.then
        others = {term for pattern in rule.when for term in (pattern[0], pattern[2])
                  if isinstance(term, int) and term != subject}
        # Each thing it is linked to may have one class or some sizes, and occurs in one link.
        classes: dict[Any, str] = {
            pattern[0]: str(pattern[2]) for pattern in rule.when
            if pattern[0] in others and pattern[1] == IS_A and isinstance(pattern[2], str)}
        links = [pattern for pattern in rule.when if pattern[0] == subject]
        ends = [pattern[2] for pattern in links if isinstance(pattern[2], int)]
        if (not isinstance(subject, int) or isinstance(target, int) or not links
                or len(links) + len(classes) != len(rule.when)
                or sorted(ends) != sorted(others) or subject in ends
                or any(isinstance(right, int) or left == subject for _, left, right in rule.tests)):
            return None
        kinds = [an(self._name(str(pattern[2]))) for pattern in links if pattern[1] == IS_A]
        if len(kinds) == 2 and len(links) == 2:
            said = f"is both {kinds[0]} and {kinds[1]}"
        else:
            said = listed([self._link(pattern, rule, classes) for pattern in links])
        if target == NOTHING:
            return f"Nothing {said}."
        return f"Whatever {said} {self._link(rule.then, rule, {})}."

    def reason(self, when: tuple[Pattern, ...], subject: Any, link: str, end: str,
               wanted: str = "") -> str:
        """Why there is always a link that a condition asks for, to something of the class `end`."""
        says = f"{self._verb(link)} {an(self._name(end)) if end else 'something'}"
        if len(when) == 1 and when[0][1] == IS_A:
            says = f"every {self._name(str(when[0][2]))} {says}"
        else:
            says = f"{self._term(subject)} {says}"
            says = f"if {listed([self._told(one) for one in when])}, {says}" if when else says
        return says if not end or wanted in ("", end, OWL + "Thing") else (
            f"{says}, which is {an(self._name(wanted))}")

    def _link(self, pattern: Pattern, rule: Rule, classes: dict[Any, str]) -> str:
        _, predicate, target = pattern
        if predicate == IS_A:
            return f"is {an(self._name(str(target)))}"
        verb = self._verb(predicate)
        if target in classes:
            return f"{verb} {an(self._name(classes[target]))}"
        if isinstance(target, int):
            sizes = [self._size(test) for test in rule.tests if test[1] == target]
            return f"{verb} {listed(sizes) or 'something'}"
        return f"{verb} {self._thing(target)}"

    def _about_several(self, rule: Rule) -> str:
        """The form that names each thing with a letter, which always works."""
        parts = [self._told(pattern) for pattern in rule.when]
        for test in rule.tests:
            other = self._term(test.right) if isinstance(test.right, int) else None
            parts.append(f"{self._term(test.left)} is {self._size(test, other)}")
        if rule.then[2] == NOTHING:
            return f"It can't be that {listed(parts)}."
        said = f"{self._told(rule.then)}."
        return f"If {listed(parts)}, then {said}" if parts else said

    def _told(self, pattern: Pattern) -> str:
        subject, predicate, target = pattern
        if predicate != IS_A:
            return f"{self._term(subject)} {self._verb(predicate)} {self._term(target)}"
        kind = f"a {self._term(target)}" if isinstance(target, int) else an(self._thing(target))
        return f"{self._term(subject)} is {kind}"

    def _term(self, one: Any) -> str:
        return chr(ord("A") + one % 26) if isinstance(one, int) else self._thing(one)

    def _size(self, test: Sequence[Any], other: str | None = None) -> str:
        comparison, _, right = test
        if comparison == "IN":
            return listed([self._thing(one) for one in right], "or")
        return SIZES[comparison].format(other or self._thing(right))

    def _verb(self, predicate: str) -> str:
        if predicate in VERBS:
            return VERBS[predicate]
        label = self._name(predicate)
        if predicate in self._attributes and not label.lower().startswith("has"):
            return f"has {label}"
        verb = label[0].lower() + label[1:] if label[1:2].islower() else label
        return f"is {verb}" if NO_VERB.fullmatch(label) else verb

    def _thing(self, term: Any) -> str:
        if isinstance(term, str):
            return self._name(term)
        text, datatype, _ = term
        return text if datatype in NUMBERS else f"“{shorten(text)}”"


def contradiction(premises: Iterable[Statement], reason: str, name: Callable[[str], str]) -> str:
    """What doesn't fit together, for the note on the record."""
    told = []
    for subject, predicate, target, *value in premises:
        end = shorten(target) if value else name(target)
        told.append(f"“{name(subject)} is {an(end)}”" if predicate == TYPE
                    else f"“{name(subject)} → {name(predicate)} → {end}”")
    how = {1: "can't be true", 2: "can't both be true"}.get(len(told), "can't all be true")
    return shorten(f"{listed(told)} {how}. {reason}" if told else reason, MOST_LETTERS)


def why_not(definition: Fact | None, name: Callable[[str], str]) -> str:
    """What the ontology's statement behind a contradiction rules out."""
    if definition is None:
        return "Two records can't be the same and different."
    subject, predicate, target = definition
    said = f"“{name(subject)}”"
    return {
        DISJOINT: f"Nothing is both {an(name(subject))} and {an(name(target))}.",
        DISJOINT_PROPERTY: f"{said} and “{name(target)}” never lead from the same record to the "
                           "same other record.",
        ASYMMETRIC: f"{said} never leads back to where it came from.",
        IRREFLEXIVE: f"{said} never leads from a record to itself.",
    }.get(target if predicate == TYPE else predicate, f"{said} has one value at most.")
