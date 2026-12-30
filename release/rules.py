"""Rules with conditions: IF some patterns match THEN one conclusion. And how they look as text.

    RULE "Influences through a messenger"
    "A cell that secretes a messenger influences every cell the messenger activates."
    IF   { ?cell lab:secretes ?messenger . ?messenger lab:activates ?other }
    THEN { ?cell lab:influences ?other }
"""

from collections.abc import Iterable, Mapping, Sequence
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
from hashlib import sha256
import json
import operator
import re
from typing import Any, NamedTuple, NoReturn

from .errors import ReleaseError
from .terms import OWL, RDF, RESERVED, XSD, Names, literal
from .text import TOO_LONG, is_too_long

# A number stands for a variable, a text for a term, and a tuple for a value, its datatype and
# its language.
Term = int | str | tuple[str, str, str]
Pattern = tuple[Term, str, Term]


class Test(NamedTuple):
    """`left` compared with `right`, which holds several terms after IN."""

    comparison: str
    left: int
    right: Any


class Rule(NamedTuple):
    """IF every pattern matches and every test passes THEN one conclusion.

    The conclusion that something belongs to owl:Nothing is a contradiction. Terms are
    identifiers for the reasoner, and IRIs everywhere else.
    """

    key: str
    when: tuple[Pattern, ...]
    then: Pattern
    tests: tuple[Test, ...] = ()
    # Positions of the definitions that a standard rule rests on.
    ontology: tuple[int, ...] = ()


class WrittenRule(NamedTuple):
    """A rule of the ontology's own, with words for people. Its key is made from its text."""

    label: str
    sentence: str
    rule: Rule
    # Where to look when it concludes too much.
    origin: str = ""


def write(label: str, sentence: str, when: Iterable[Pattern], then: Pattern,
          tests: Iterable[Test] = (), origin: str = "") -> WrittenRule:
    rule = numbered(when, then, tests)
    key = f"{RESERVED}rule:{sha256(text_of(rule).encode()).hexdigest()}"
    return WrittenRule(label, sentence, rule._replace(key=key), origin)


def numbered(when: Iterable[Pattern], then: Pattern, tests: Iterable[Test] = ()) -> Rule:
    """Number the variables by first use, so that equal rules get equal texts and keys.

    Two variables that have to be equal become one. That also spares trying every pair.
    """
    tests = list(tests)
    numbers: dict[int, int] = {}
    same: dict[int, int] = {}

    def first(term: Any) -> Any:
        while term in same:
            term = same[term]
        return term

    def renumber(term: Any) -> Any:
        term = first(term)
        return numbers.setdefault(term, len(numbers)) if isinstance(term, int) else term

    def pattern(one: Pattern) -> Pattern:
        return renumber(one[0]), one[1], renumber(one[2])

    for comparison, left, right in tests:
        if comparison == "=" and isinstance(right, int) and first(left) != first(right):
            same[first(right)] = first(left)
    return Rule("", tuple(dict.fromkeys(map(pattern, when))), pattern(then), tuple(
        Test(name, renumber(left), renumber(right)) for name, left, right in tests
        if name != "=" or not isinstance(right, int)))


def text_of(rule: Rule) -> str:
    """The one form in which a released ontology holds a rule."""
    conditions = [_pattern_text(pattern) for pattern in rule.when]
    for comparison, left, right in rule.tests:
        other = _term_text(right) if comparison != "IN" else (
            f"({', '.join(map(_term_text, right))})")
        conditions.append(f"FILTER({_term_text(left)} {comparison} {other})")
    return f"IF {{ {' . '.join(conditions)} }} THEN {{ {_pattern_text(rule.then)} }}"


def _pattern_text(pattern: Pattern) -> str:
    subject, predicate, target = pattern
    link = "a" if predicate == RDF + "type" else f"<{predicate}>"
    return f"{_term_text(subject)} {link} {_term_text(target)}"


def _term_text(term: Term) -> str:
    if isinstance(term, int):
        return f"?x{term + 1}"
    return f"<{term}>" if isinstance(term, str) else literal(*term)


def identified(rule: Rule, names: Names) -> Rule:
    """The same rule with identifiers instead of IRIs, which is what the reasoner works with."""

    def term(one: Any) -> Any:
        return names.id(one) if isinstance(one, str) else one

    def pattern(one: Pattern) -> Pattern:
        return term(one[0]), term(one[1]), term(one[2])

    return Rule(term(rule.key), tuple(map(pattern, rule.when)), pattern(rule.then), tuple(
        Test(name, left, tuple(map(term, right)) if name == "IN" else term(right))
        for name, left, right in rule.tests), rule.ontology)


NUMBERS = frozenset("""decimal integer double float long int short byte nonNegativeInteger
    positiveInteger nonPositiveInteger negativeInteger unsignedLong unsignedInt unsignedShort
    unsignedByte""".split())
DAY = re.compile(r"\d{4}-\d\d-\d\d")
MOMENT = re.compile(rf"({DAY.pattern}T\d\d:\d\d:\d\d)(\.\d+)?(Z|[+-]\d\d:\d\d)?")
SIZES = frozenset(("number", "date", "dateTime", "dateTime without a time zone"))
BY_SIZE = {"<": operator.lt, "<=": operator.le, ">": operator.gt, ">=": operator.ge}


def measure(value: Sequence[str]) -> tuple[str, Any]:
    """What a value stands for, so that 7, 07 and 7.0 are equal and sizes can be compared."""
    text, datatype, language = value
    if language:
        return "@" + language.lower(), text
    try:
        if datatype in NUMBERS and not (number := Decimal(text)).is_nan():
            return "number", number
        if datatype == "date" and DAY.fullmatch(text):
            return "date", text
        if datatype == "dateTime" and (parts := MOMENT.fullmatch(text)):
            start, fraction, zone = parts.groups()
            moment = datetime.fromisoformat(start + (zone or "Z").replace("Z", "+00:00"))
            return ("dateTime" if zone else "dateTime without a time zone",
                    (moment.astimezone(timezone.utc), (fraction or "").rstrip("0.")))
    except (InvalidOperation, ValueError, OverflowError):
        pass
    if datatype == "boolean":
        text = {"1": "true", "0": "false"}.get(text, text)
    return datatype, text


def passes(comparison: str, left: Any, right: Any) -> bool:
    """Compare two records by identifier, or two measured values. What has no size fails."""
    if comparison == "IN":
        return left in right
    if comparison in ("=", "!="):
        return (left == right) == (comparison == "=")
    return (isinstance(left, tuple) and isinstance(right, tuple) and left[0] == right[0]
            and left[0] in SIZES and BY_SIZE[comparison](left[1], right[1]))


TOKEN = re.compile(r"""
    (?P<space>\s+|\#[^\n]*)
  | (?P<iri><[A-Za-z][A-Za-z0-9+.-]*:[^<>"{}|^`\\\s]*>)
  | (?P<text>"(?:[^"\\\n]|\\.)*")
  | (?P<variable>\?\w+)
  | (?P<number>[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?)
  | (?P<name>(?:[A-Za-z][\w-]*)?:(?:[\w%-](?:[\w.%-]*[\w%-])?)?)
  | (?P<word>[A-Za-z]+)
  | (?P<language>@[A-Za-z]+(?:-[A-Za-z0-9]+)*)
  | (?P<sign>\^\^|&&|[<>!]=|[<>={}().,])
""", re.VERBOSE)
COMPARISONS = ("=", "!=", *BY_SIZE)


class Reader:
    """Reads the text of one or many rules.

    `kinds` says what each term of the ontology is: a class, a relationship or an attribute.
    """

    def __init__(self, where: str, text: str, kinds: Mapping[str, str] | None = None) -> None:
        self._where = where
        self._kinds = kinds
        self._prefixes: dict[str, str] = {}
        self._variables: dict[str, int] = {}
        self._line = 1
        self._tokens: list[tuple[str, str, int]] = []
        position, line = 0, 1
        while position < len(text):
            token = TOKEN.match(text, position)
            if token is None:
                self._line = line
                self._fail("a text that doesn't end on its line" if text[position] == '"'
                           else "something that isn't part of a rule")
            if token.lastgroup != "space":
                self._tokens.append((str(token.lastgroup), token.group(), line))
            position = token.end()
            line += token.group().count("\n")
        self._tokens.append(("end", "", line))
        self._place = 0

    def own_rules(self) -> list[WrittenRule]:
        """The rules in a file that people write."""
        found: dict[str, WrittenRule] = {}
        while self._kind() != "end":
            if self._took("PREFIX"):
                prefix = self._take("name", "a prefix such as lab:")
                self._prefixes[prefix] = self._take("iri", "an address in < and >")[1:-1]
                continue
            self._expect("RULE")
            origin = f"{self._where} line {self._line}"
            label = self._words("the name of the rule in quotes")
            sentence = self._words("a sentence in quotes that explains the rule")
            rule = self._rule()
            if not rule.when:
                self._fail("a rule without a pattern in IF")
            written = write(label, sentence, rule.when, rule.then, rule.tests, origin)
            if written.rule.key in found or label in (other.label for other in found.values()):
                self._fail("a rule with the name or the content of an earlier one")
            found[written.rule.key] = written
        return list(found.values())

    def one_rule(self) -> Rule:
        """The rule in a text that `text_of` wrote."""
        rule = self._rule()
        if self._kind() != "end":
            self._fail("more than one rule")
        return rule

    def _fail(self, what: str) -> NoReturn:
        raise ReleaseError(f"{self._where} line {self._line}: {what}")

    def _kind(self) -> str:
        return self._tokens[self._place][0]

    def _next(self) -> str:
        _, text, self._line = self._tokens[self._place]
        self._place += self._kind() != "end"
        return text

    def _take(self, kind: str, what: str) -> str:
        found, text = self._kind(), self._next()
        if found != kind:
            self._fail(f"expected {what}")
        return text

    def _took(self, text: str) -> bool:
        kind, found, _ = self._tokens[self._place]
        if (found.upper() if kind == "word" else found) != text:
            return False
        self._next()
        return True

    def _expect(self, text: str) -> None:
        if not self._took(text):
            self._next()
            self._fail(f"expected {text}")

    def _words(self, what: str) -> str:
        text = " ".join(self._unquote(self._take("text", what)).split())
        if not text or not text.isprintable():
            self._fail(f"expected {what}")
        if is_too_long(text):
            self._fail(TOO_LONG)
        return text

    def _unquote(self, text: str) -> str:
        try:
            return json.loads(text, strict=False)
        except ValueError:
            self._fail("a backslash in quotes that doesn't belong there")

    def _rule(self) -> Rule:
        self._variables = {}
        when: list[Pattern] = []
        tests: list[Test] = []
        self._expect("IF")
        self._expect("{")
        while not self._took("}"):
            if self._took("FILTER"):
                tests += self._filter()
            else:
                when.append(self._pattern())
            self._took(".")
        used = {term for pattern in when for term in pattern if isinstance(term, int)}
        self._expect("THEN")
        self._expect("{")
        then = self._pattern()
        self._took(".")
        self._expect("}")
        if isinstance(then[2], tuple) or (self._kinds or {}).get(then[1]) == "attribute":
            self._fail("a conclusion that is an attribute. Only classes and links can follow")
        if then[1] == RDF + "type" and isinstance(then[2], int):
            self._fail("a conclusion without the name of its class")
        classes = {pattern[2] for pattern in when if pattern[1] == RDF + "type"}
        if then[0] in classes or then[1] != RDF + "type" and then[2] in classes:
            self._fail("a class where a record belongs")
        if not {term for term in then if isinstance(term, int)} <= used:
            self._fail("a variable in THEN that isn't in IF")
        if not {term for test in tests for term in test[1:] if isinstance(term, int)} <= used:
            self._fail("a variable in FILTER that is in no pattern")
        return Rule("", tuple(when), then, tuple(tests))

    def _pattern(self) -> Pattern:
        subject = self._term()
        if isinstance(subject, tuple) or subject in (self._kinds or ()):
            self._fail("something else where a record belongs")
        predicate = RDF + "type" if self._took("A") else self._known("relationship")
        if predicate == RDF + "type":
            return subject, predicate, (
                self._term() if self._kind() == "variable" else self._known("class"))
        target = self._term()
        if target in (self._kinds or ()):
            self._fail("a class or relationship where a record or value belongs")
        return subject, predicate, target

    def _known(self, kind: str) -> str:
        """A class or relationship by name, which the ontology has to declare."""
        if self._kind() == "variable":
            self._next()
            self._fail(f"a variable where the name of a {kind} belongs")
        iri = self._iri()
        declared = kind if self._kinds is None else self._kinds.get(iri)
        if declared != kind and iri not in (OWL + "Nothing", RDF + "type") and (
                (kind, declared) != ("relationship", "attribute")):
            self._fail(f"a {kind} that the ontology doesn't declare")
        return iri

    def _iri(self) -> str:
        if self._kind() == "iri":
            iri = self._next()[1:-1]
        else:
            name = self._take("name", "an address or a name with a prefix")
            prefix, _, rest = name.partition(":")
            if prefix + ":" not in self._prefixes:
                self._fail("a prefix that no PREFIX line explains")
            iri = self._prefixes[prefix + ":"] + rest
        if iri.startswith(RESERVED):
            self._fail("an address that is reserved for Procyon")
        return iri

    def _term(self) -> Term:
        kind = self._kind()
        if kind == "variable":
            return self._variables.setdefault(self._next(), len(self._variables))
        if kind == "number":
            text = self._next()
            return text, "double" if "e" in text.lower() else (
                "decimal" if "." in text else "integer"), ""
        if kind == "text":
            text = self._unquote(self._next())
            if self._kind() == "language":
                return text, "", self._next()[1:].lower()
            if not self._took("^^"):
                return text, "", ""
            datatype = self._iri()
            if not datatype.startswith(XSD):
                self._fail("a datatype that isn't one of XML Schema's")
            return text, "" if datatype == XSD + "string" else datatype[len(XSD):], ""
        for word in ("true", "false"):
            if self._took(word.upper()):
                return word, "boolean", ""
        return self._iri()

    def _filter(self) -> Iterable[Test]:
        self._expect("(")
        while True:
            left = self._term()
            if not isinstance(left, int):
                self._fail("a comparison that doesn't start with a variable")
            if self._took("IN"):
                self._expect("(")
                several = [self._term()]
                while self._took(","):
                    several.append(self._term())
                self._expect(")")
                yield Test("IN", left, tuple(several))
            else:
                comparison = self._next()
                if comparison not in COMPARISONS:
                    self._fail("expected one of = != < <= > >= IN")
                right = self._term()
                if comparison in BY_SIZE and not isinstance(right, int) and (
                        isinstance(right, str) or measure(right)[0] not in SIZES):
                    self._fail("a comparison by size with something that has none")
                yield Test(comparison, left, right)
            if not self._took("&&"):
                break
        self._expect(")")
