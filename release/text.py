"""Labels, codes and descriptions: at most one plain text of each per term."""

from typing import Any

from pyoxigraph import Literal

from .errors import Problems
from .terms import DCTERMS, RDF, RDFS, SKOS, XSD

LABELS = {RDFS + "label", SKOS + "prefLabel"}
CODES = {SKOS + "notation", DCTERMS + "identifier"}
DESCRIPTIONS = {RDFS + "comment", SKOS + "definition", DCTERMS + "description"}


def is_plain(term: Any) -> bool:
    return (isinstance(term, Literal) and term.direction is None
            and term.datatype.value in (XSD + "string", RDF + "langString")
            and bool(term.value.strip()))


def plain_text(where: str, texts: dict[str, str], key: str, term: Any,
               problems: Problems) -> None:
    if not is_plain(term):
        problems.add(where, "label, code or description that is not plain text")
    elif texts.setdefault(key, term.value) != term.value:
        problems.add(where, "second label, code or description for one term")
