"""Read a record graph against its ontology. Anything outside the profile is refused."""

from collections import defaultdict
from collections.abc import Collection, Iterable
from typing import Any

from pyoxigraph import BlankNode, Literal, NamedNode, Quad

from .content import Content, Note
from .errors import Problems
from .ontology import Ontology
from .reasoner import broader
from .terms import (
    COMMON, DIFFERENT, EQUIVALENT_CLASS, IDENTIFIER, OTHER_NAME, PROCYON, RDF, RESERVED,
    STANDARD_IRIS, SUBCLASS, TYPE, XSD, Names)
from .text import CODES, DESCRIPTIONS, LABELS, TOO_LONG, is_plain, is_too_long, plain_text

LINKS_ONLY = COMMON.keys() - {OTHER_NAME} | {DIFFERENT}
PUBLISHER_NOTES = {PROCYON + "uncertain": "uncertain", PROCYON + "note": "other"}


class RecordReader:
    """Call `read` for each source file, then `finish`."""

    def __init__(self, name: str, names: Names, ontology: Ontology,
                 definitions: Collection[str], problems: Problems) -> None:
        self._name = name
        self._names = names
        self._ontology = ontology
        self._definitions = definitions
        self._problems = problems
        self._content = Content()
        # Each statement with the file it came from, so a late refusal can still name the file.
        self._facts: dict[tuple[str, str, str], str] = {}
        self._values: set[tuple[str, str, str, str, str]] = set()
        self._notes: set[Note] = set()
        self._texts: set[tuple[str, str, str]] = set()
        self._subjects: dict[str, str] = {}
        self._repeats: dict[str, set[tuple]] = defaultdict(set)
        self._predicates: dict[str, str | None] = {}

    def read(self, file: str, quads: Iterable[Quad]) -> None:
        for quad in quads:
            check = self._add(file, quad.subject, quad.predicate.value, quad.object)
            if check:
                self._problems.add(file, check)

    def finish(self, notes: Iterable[Note] = ()) -> Content:
        """Check the graph as a whole. `notes` adds those that a released graph holds."""
        labels = self._content.labels
        for key, file in self._subjects.items():
            if key not in labels:
                self._problems.add(file, "about a record without a label")
        for (_, predicate, target), file in self._facts.items():
            if predicate != TYPE and target not in labels:
                self._problems.add(file, "link to a record this graph doesn't describe")
        self._problems.add(self._name, "identifier shared by two IRIs", self._names.collisions)
        self._problems.stop_if_any()
        self._content.facts = list(self._facts)
        self._content.values = list(self._values)
        self._content.notes = [*self._notes, *self._repeated(), *notes]
        self._content.types = self._types()
        return self._content

    def _add(self, file: str, subject: Any, predicate: str, target: Any) -> str | None:
        """Take in one statement, or name the check it fails."""
        if isinstance(subject, BlankNode) or isinstance(target, BlankNode):
            return "blank node"
        if not isinstance(target, (NamedNode, Literal)):
            return "quoted statement"
        if subject.value.startswith(RESERVED):
            return "reserved IRI"
        if subject.value in STANDARD_IRIS:
            return "definition in a record graph"
        key = self._names.id(subject.value)
        if key in self._definitions:
            return "definition in a record graph"
        self._subjects.setdefault(key, file)
        if predicate in LABELS or predicate in CODES or predicate in DESCRIPTIONS:
            texts = (self._content.labels if predicate in LABELS else self._content.codes
                     if predicate in CODES else self._content.descriptions)
            plain_text(file, texts, key, target, self._problems)
            self._once(self._texts, (key, predicate, getattr(target, "language", "") or ""))
            return None
        if predicate in PUBLISHER_NOTES:
            if not is_plain(target):
                return "note that is not plain text"
            if is_too_long(target.value):
                return TOO_LONG
            self._once(self._notes, (key, PUBLISHER_NOTES[predicate], target.value))
            return None
        return self._add_fact(file, key, predicate, target)

    def _once(self, seen: set, statement: tuple) -> None:
        if statement in seen:
            self._repeats[statement[0]].add(statement)
        seen.add(statement)

    def _add_fact(self, file: str, key: str, predicate: str, target: Any) -> str | None:
        relation = self._relation(predicate)
        if relation is None:
            return "undeclared predicate"
        if relation == OTHER_NAME and not is_plain(target):
            return "other name that is not plain text"
        if isinstance(target, NamedNode):
            other = self._names.id(target.value)
            if relation == TYPE and other not in self._ontology.classes:
                return "class that the ontology doesn't declare"
            fact = (key, relation, other)
            if fact in self._facts:
                self._repeats[key].add(fact)
            else:
                self._facts[fact] = file
            return None
        if relation in LINKS_ONLY:
            return "literal where a record or class belongs"
        if is_too_long(target.value):
            return TOO_LONG
        datatype = target.datatype.value
        if datatype == RDF + "langString" or datatype == XSD + "string":
            local = ""
        elif datatype.startswith(XSD) and IDENTIFIER.fullmatch(datatype[len(XSD):]):
            local = datatype[len(XSD):]
        else:
            return "unsupported datatype"
        self._once(self._values, (key, relation, target.value, local, target.language or ""))
        return None

    def _relation(self, predicate: str) -> str | None:
        if predicate not in self._predicates:
            key = STANDARD_IRIS.get(predicate) or self._names.id(predicate)
            allowed = key == TYPE or key in self._ontology.relationships
            self._predicates[predicate] = key if allowed else None
        return self._predicates[predicate]

    def _repeated(self) -> Iterable[Note]:
        for key, statements in self._repeats.items():
            only = next(iter(statements))
            if len(statements) == 1 and only in self._facts and only[1] != TYPE:
                # The relationship isn't named, because a new label for it in the ontology
                # would then change this graph.
                text = (f"The source states the link to {self._content.labels[only[2]]} "
                        "more than once. It is counted once.")
            elif len(statements) == 1:
                text = "The source repeats 1 statement about this record. It is counted once."
            else:
                text = (f"The source repeats {len(statements)} statements about this record. "
                        "Each is counted once.")
            yield key, "repeated", text

    def _types(self) -> dict[str, str]:
        """The narrowest recorded class of each record, or the first by identifier of several."""
        wider = broader(self._ontology.content.facts, SUBCLASS, EQUIVALENT_CLASS)
        recorded: dict[str, list[str]] = {}
        for key, predicate, target in self._facts:
            if predicate == TYPE:
                recorded.setdefault(key, []).append(target)
        return {key: classes[0] if len(classes) == 1 else min(
                    (kind for kind in classes
                     if not any(kind in wider.get(other, ()) for other in classes)),
                    default=min(classes))
                for key, classes in recorded.items()}
