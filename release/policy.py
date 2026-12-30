"""Refuse content that must never be released, before anything else looks at it."""

from collections.abc import Iterable, Iterator
from pathlib import Path
import re

import pyoxigraph

from .config import Fields, is_iri, read_json
from .errors import Problems, ReleaseError

PREDICATE = "prohibited predicate"
PATTERN = "prohibited pattern"


class Policy:
    def __init__(self, predicates: Iterable[str], patterns: Iterable[str]) -> None:
        self._predicates = frozenset(predicates)
        self._patterns = [re.compile(pattern) for pattern in patterns]

    @classmethod
    def load(cls, path: Path) -> "Policy":
        with Fields(path.name, read_json(path)) as top:
            top.version_one()
            with Fields(f"{path.name}: prohibited", top.take("prohibited", dict)) as fields:
                predicates = fields.take("predicates", list)
                patterns = fields.take("patterns", list)
        if not all(isinstance(iri, str) and is_iri(iri) for iri in predicates):
            raise ReleaseError(f"{path.name}: predicates must be IRIs")
        try:
            if all(isinstance(pattern, str) and pattern for pattern in patterns):
                return cls(predicates, patterns)
        except re.error:
            pass
        raise ReleaseError(f"{path.name}: patterns must be regular expressions")

    def allows(self, text: str) -> bool:
        return not any(pattern.search(text) for pattern in self._patterns)

    def screen(self, where: str, quads: Iterable[pyoxigraph.Quad],
               problems: Problems) -> Iterator[pyoxigraph.Quad]:
        """Pass on the statements that are allowed and count the others.

        IRIs are checked too, because the end of one can become a visible identifier.
        """
        last_subject = None
        subject_allowed = True
        for quad in quads:
            subject, predicate = quad.subject, quad.predicate.value
            if subject != last_subject:
                last_subject, subject_allowed = subject, self._allows_term(subject)
            if predicate in self._predicates or self._is_prohibited(subject, quad.object):
                problems.add(where, PREDICATE)
            elif not (subject_allowed and self.allows(predicate)
                      and self._allows_term(quad.object)):
                problems.add(where, PATTERN)
            else:
                yield quad

    def check_texts(self, where: str, texts: Iterable[str]) -> None:
        """Check texts that Release itself added, such as notes that quote a label."""
        count = sum(not self.allows(text) for text in texts)
        if count:
            raise ReleaseError(f"{where}: {PATTERN} in generated text ({count})")

    def _is_prohibited(self, *terms: object) -> bool:
        return any(isinstance(term, pyoxigraph.NamedNode) and term.value in self._predicates
                   for term in terms)

    def _allows_term(self, term: object) -> bool:
        if isinstance(term, (pyoxigraph.NamedNode, pyoxigraph.Literal)):
            return self.allows(term.value)
        # A quoted statement is searched whole. Blank nodes hold no text of their own.
        return isinstance(term, pyoxigraph.BlankNode) or self.allows(str(term))
