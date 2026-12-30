"""Read source files as a stream of statements, repeats included."""

from collections.abc import Iterator
from hashlib import sha256

import pyoxigraph

from .config import FORMATS, SourceFile, read_bytes
from .errors import Problems, ReleaseError


def parse(name: str, data: bytes, syntax: pyoxigraph.RdfFormat,
          base: str | None = None) -> Iterator[pyoxigraph.Quad]:
    try:
        yield from pyoxigraph.parse(data, format=syntax, base_iri=base)
    except (SyntaxError, ValueError, OSError) as error:
        # The parser quotes the text it stopped at, so only the line number is passed on.
        line = getattr(error, "lineno", None)
        where = f" at line {line}" if line else ""
        raise ReleaseError(f"{name}: not valid {syntax.name}{where}") from None


def read(file: SourceFile, problems: Problems) -> Iterator[pyoxigraph.Quad]:
    data = read_bytes(file.path)
    if file.sha256 and sha256(data).hexdigest() != file.sha256:
        raise ReleaseError(f"{file.name}: SHA-256 differs from the configuration")
    wanted = pyoxigraph.NamedNode(file.graph) if file.graph else pyoxigraph.DefaultGraph()
    found = False
    for quad in parse(file.name, data, FORMATS[file.path.suffix.lower()]):
        if quad.graph_name == wanted:
            found = True
            yield quad
        elif not file.graph:
            problems.add(file.name, "in a named graph that the configuration doesn't name")
    if file.graph and not found:
        raise ReleaseError(f"{file.name}: the configured graph is empty or absent")
