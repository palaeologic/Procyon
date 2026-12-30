"""Find out what kind of file someone has and read it, or say what they can do about it."""

from collections.abc import Iterator
from pathlib import Path
import re
from urllib.parse import quote

from pyoxigraph import Quad, RdfFormat

from .config import FORMATS, read_bytes
from .errors import ReleaseError
from .read import parse

XML_STARTS = (b"<?xml", b"<!", b"<rdf:RDF", b"<RDF", b"<Ontology", b"<html")
COMMENT = re.compile(rb"<!--.*?-->", re.DOTALL)
FIRST_ELEMENT = re.compile(rb"<(?:[\w.-]+:)?([\w.-]+)")
# An entity that uses others can grow tenfold with each level, until no memory is left.
NESTED_ENTITY = re.compile(rb"<!ENTITY\s[^>]*?[\"'][^\"'>]*&(?!#)")
OTHER_SYNTAXES = (
    (re.compile(rb"(Prefix|Ontology)\s*\("), "OWL functional syntax"),
    (re.compile(rb"(Prefix|Ontology):"), "OWL Manchester syntax"),
    (re.compile(rb"format-version:"), "the OBO format"),
)


def read_any(path: Path) -> Iterator[Quad]:
    """Statements of an RDF file of any common kind. Nothing is ever downloaded."""
    data = read_bytes(path)
    syntax = _syntax(path, data)
    # Addresses that are relative to the document need one for it. The folder stays private.
    base = f"file:///{quote(path.name)}"
    try:
        yield from parse(path.name, data, syntax, base)
    except ReleaseError as error:
        if syntax != RdfFormat.JSON_LD:
            raise
        raise ReleaseError(f"{error}. If it takes its context from the web, copy the context "
                           "into the file, because Procyon downloads nothing") from None


def _syntax(path: Path, data: bytes) -> RdfFormat:
    if data.startswith(b"\x1f\x8b") or data.startswith(b"PK"):
        raise ReleaseError(f"{path.name}: this file is compressed. Unpack it first")
    start = data[:65536].lstrip(b"\xef\xbb\xbf \t\r\n")
    if start.lower().startswith(tuple(text.lower() for text in XML_STARTS)):
        first = FIRST_ELEMENT.search(COMMENT.sub(b"", start))
        name = first[1].lower() if first else b""
        if name == b"html":
            raise ReleaseError(f"{path.name}: this is a web page. Download the file itself")
        if name == b"ontology":
            raise _unreadable(path, "OWL/XML")
        if NESTED_ENTITY.search(start):
            raise ReleaseError(f"{path.name}: has XML entities that use other entities")
        return RdfFormat.RDF_XML
    for pattern, syntax in OTHER_SYNTAXES:
        if pattern.match(start):
            raise _unreadable(path, syntax)
    suffix = path.suffix.lower()
    if suffix in (".jsonld", ".json"):
        return RdfFormat.JSON_LD
    return FORMATS.get(suffix, RdfFormat.TURTLE)


def _unreadable(path: Path, syntax: str) -> ReleaseError:
    return ReleaseError(f"{path.name}: this is {syntax}, which Procyon can't read. Open it in an "
                        "ontology editor such as Protégé, and save it as Turtle or RDF/XML")
