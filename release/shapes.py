"""Validate a graph with SHACL Core, offline and without letting data reach a log."""

from collections.abc import Iterator
from contextlib import contextmanager
from hashlib import sha256
import logging
from pathlib import Path
import warnings

import pyoxigraph
import pyshacl
from pyshacl.graph_abstraction import DataGraph
from rdflib import Graph
from rdflib.namespace import OWL, SH

from .config import read_bytes
from .errors import ReleaseError

# SHACL Core only. SPARQL and JavaScript shapes could reach the network or quote data.
CORE = frozenset(SH[name] for name in """
    targetClass targetNode targetSubjectsOf targetObjectsOf property node path inversePath
    alternativePath zeroOrMorePath oneOrMorePath zeroOrOnePath class datatype nodeKind minCount
    maxCount minExclusive minInclusive maxExclusive maxInclusive minLength maxLength pattern
    flags languageIn uniqueLang equals disjoint lessThan lessThanOrEquals not and or xone
    qualifiedValueShape qualifiedValueShapesDisjoint qualifiedMinCount qualifiedMaxCount closed
    ignoredProperties hasValue in severity message name description order group defaultValue
    deactivated""".split())


class Shapes:
    def __init__(self, path: Path) -> None:
        self._name = path.name
        data = read_bytes(path)
        self.sha256 = sha256(data).hexdigest()
        if path.suffix.lower() not in (".ttl", ".nt"):
            raise ReleaseError(f"{path.name}: unsupported format")
        try:
            with _silent():
                self._graph = Graph().parse(
                    data=data, format="nt" if path.suffix.lower() == ".nt" else "turtle")
        except Exception:
            raise ReleaseError(f"{path.name}: not valid RDF") from None
        used = {predicate for predicate in self._graph.predicates()
                if str(predicate).startswith(str(SH))}
        if not used:
            raise ReleaseError(f"{path.name}: holds no shapes")
        if used - CORE or (None, OWL.imports, None) in self._graph:
            raise ReleaseError(f"{path.name}: only SHACL Core without imports is supported")
        self._messages = set(self._graph.objects(None, SH.message))

    def missing(self, where: str, data: pyoxigraph.Store) -> list[tuple[str, str]]:
        """IRIs of records that lack something, with the shape's message. Refuses all else."""
        with _silent():
            try:
                conforms, report, _ = pyshacl.validate(
                    DataGraph.from_oxigraph_store(data), shacl_graph=self._graph,
                    inference="none", inplace=True)
            except Exception:
                raise ReleaseError(f"{self._name}: SHACL could not check {where}") from None
        if conforms:
            return []
        found = set()
        violations = unexplained = 0
        for result in report.objects(None, SH.result):
            if (report.value(result, SH.resultSeverity) != SH.Warning
                    or report.value(result, SH.sourceConstraintComponent)
                    != SH.MinCountConstraintComponent):
                violations += 1
                continue
            messages = set(report.objects(result, SH.resultMessage))
            # A message that pySHACL makes up itself quotes the data.
            if len(messages) != 1 or not messages <= self._messages:
                unexplained += 1
                continue
            found.add((str(report.value(result, SH.focusNode)), str(messages.pop())))
        if violations:
            raise ReleaseError(f"{where}: SHACL violation ({violations})")
        if unexplained:
            raise ReleaseError(f"{self._name}: a warning needs one sh:message ({unexplained})")
        return sorted(found)


@contextmanager
def _silent() -> Iterator[None]:
    """rdflib and pySHACL log the values they stumble over."""
    before = logging.root.manager.disable
    logging.disable(logging.CRITICAL)
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            yield
    finally:
        logging.disable(before)
