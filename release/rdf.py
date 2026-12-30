"""Write a graph as sorted N-Quads, and read one back. Conclusions carry PROV-O proofs."""

from collections import defaultdict
from collections.abc import Iterable, Iterator, Sequence
from hashlib import sha256
from itertools import islice
import json
from typing import NamedTuple

from pyoxigraph import NamedNode, Quad, RdfFormat

from .content import Content, Note
from .errors import ReleaseError
from .reasoner import VERSION, Fact, Proof, Value
from .read import parse
from .rules import text_of
from .terms import (
    DCTERMS, PROCYON, PROV, RANGE, RDF, RDFS, RESERVED, XSD, Names, literal)

NOTE = RESERVED + "note:"
PROOF = RESERVED + "proof:"
STATEMENT = RESERVED + "statement:"
ASSOCIATION = RESERVED + "association:"
REASONER = f"{RESERVED}reasoner:{VERSION}"
CATEGORY_CLASSES = {
    "class": RDFS + "Class",
    "relationship": RDF + "Property",
    "rule": PROV + "Plan",
}
PUBLISHED_NOTES = {"uncertain": PROCYON + "uncertain", "other": PROCYON + "note"}


class References(NamedTuple):
    """`<id>@<version>` of a graph of conclusions and of its two sources."""

    graph: str
    records: str
    ontology: str


class Evidence(NamedTuple):
    """What a graph of conclusions needs in order to name its premises."""

    names: References
    records: Sequence[Fact]
    values: Sequence[Value]
    conclusions: Sequence[Fact]
    ontology: Sequence[Fact]
    fingerprints: list[str]

    def premises(self, proof: Proof) -> Iterator[tuple[str, Fact | Value, str]]:
        """Each in reading order: its graph, what it says, and a conclusion's fingerprint."""
        for i in proof.records:
            if i < len(self.records):
                yield self.names.records, self.records[i], ""
            elif (i := i - len(self.records)) < len(self.values):
                yield self.names.records, self.values[i], ""
            else:
                i -= len(self.values)
                yield self.names.graph, self.conclusions[i], self.fingerprints[i]
        for i in proof.ontology:
            yield self.names.ontology, self.ontology[i], ""

    def told(self, proof: Proof) -> Iterator[str]:
        """The premises as they appear in the text behind a fingerprint."""
        for graph, (*terms, end), print_ in self.premises(proof):
            if len(terms) == 4:
                value = json.dumps([*terms[2:], end], ensure_ascii=False, separators=(",", ":"))
                terms, end = terms[:2], value
            yield " ".join((graph, *terms, end, print_)).rstrip()


def export(content: Content, names: Names, graph_iri: str,
           evidence: Evidence | None = None) -> Iterator[bytes]:
    """The whole graph as N-Quads in byte order, without ever holding all of it in memory."""
    end = f" <{graph_iri}> .\n"
    blocks = _merge(_about_terms(content, names, end), _generated(content, names, end, evidence))
    while batch := list(islice(blocks, 1000)):
        yield "".join(batch).encode()


def _merge(own: Iterator[str], generated: Iterator[str]) -> Iterator[str]:
    """No source uses the reserved prefix, so Procyon's own nodes form one unbroken run."""
    for block in own:
        if block > f"<{RESERVED}":
            yield from generated
            yield block
            yield from own
            return
        yield block
    yield from generated


def read_released(name: str, data: bytes, graph_iri: str) -> tuple[list[Quad], list[Note]]:
    """The statements of a released graph, and its generated notes with record IRIs."""
    quads: list[Quad] = []
    notes: dict[str, dict[str, str]] = defaultdict(dict)
    graph = NamedNode(graph_iri)
    for quad in parse(name, data, RdfFormat.N_QUADS):
        if quad.graph_name != graph:
            raise ReleaseError(f"{name}: a statement in another graph")
        subject = getattr(quad.subject, "value", "")
        if subject.startswith(NOTE):
            notes[subject][quad.predicate.value] = getattr(quad.object, "value", "")
        else:
            quads.append(quad)
    try:
        return quads, [(note[DCTERMS + "subject"], note[PROCYON + "reason"],
                        note[RDFS + "comment"]) for note in notes.values()]
    except KeyError:
        raise ReleaseError(f"{name}: an incomplete note") from None


def _block(subject: str, pairs: Iterable[tuple[str, str]], end: str) -> str:
    """All statements about one subject. `pairs` are predicate IRIs and written objects."""
    return "".join(sorted(f"<{subject}> <{predicate}> {target}{end}"
                          for predicate, target in pairs))


def _about_terms(content: Content, names: Names, end: str) -> Iterator[str]:
    facts, values = _by_subject(content.facts), _by_subject(content.values)
    published: dict[str, list[tuple[str, str]]] = defaultdict(list)
    for key, reason, text in content.notes:
        if reason in PUBLISHED_NOTES:
            published[key].append((PUBLISHED_NOTES[reason], literal(text)))
    subjects = {names.iri(key): key for key in facts.keys() | content.labels.keys()}
    for iri in sorted(subjects, key=lambda iri: f"<{iri}>"):
        key = subjects[iri]
        pairs = list(published.get(key, ()))
        if key in content.labels:
            pairs.append((RDFS + "label", literal(content.labels[key])))
        if key in content.descriptions:
            pairs.append((DCTERMS + "description", literal(content.descriptions[key])))
        if key in content.codes:
            pairs.append((DCTERMS + "identifier", literal(content.codes[key])))
        if key in content.categories:
            category = CATEGORY_CLASSES[content.categories[key]]
            pairs.append((RDF + "type", f"<{category}>"))
        first, last = facts.get(key, (0, 0))
        pairs += [(names.iri(predicate), f"<{names.iri(target)}>")
                  for _, predicate, target in content.facts[first:last]]
        if key in content.rules:
            pairs.append((PROCYON + "ruleText", literal(text_of(content.rules[key].rule))))
        first, last = values.get(key, (0, 0))
        # The range of an attribute is kept as a value but is an IRI in RDF.
        pairs += [(names.iri(predicate), f"<{XSD}{value}>" if predicate == RANGE
                   else literal(value, datatype, language))
                  for _, predicate, value, datatype, language in content.values[first:last]]
        yield _block(iri, pairs, end)


def _by_subject(rows: list[tuple]) -> dict[str, tuple[int, int]]:
    """Where each subject's rows start and end. Rows of one subject follow each other."""
    spans: dict[str, tuple[int, int]] = {}
    start = 0
    for i in range(1, len(rows) + 1):
        if i == len(rows) or rows[i][0] != rows[start][0]:
            spans[rows[start][0]] = (start, i)
            start = i
    return spans


def _generated(content: Content, names: Names, end: str,
               evidence: Evidence | None) -> Iterator[str]:
    """Nodes that Procyon names itself. The kinds follow in the byte order of their names."""
    if evidence:
        for rule in sorted({proof.rule for proof in content.proofs or ()}):
            yield _block(ASSOCIATION + rule, [
                (RDF + "type", f"<{PROV}Association>"),
                (PROV + "agent", f"<{REASONER}>"),
                (PROV + "hadPlan", f"<{names.iri(rule)}>")], end)
    yield from _notes(content, names, end)
    if evidence:
        yield from _proofs(content.proofs or [], evidence, end)
        yield _block(REASONER, [(RDF + "type", f"<{PROV}SoftwareAgent>"),
                                (DCTERMS + "hasVersion", literal(VERSION))], end)
        yield from _statements(content.facts, names, evidence, end)


def _notes(content: Content, names: Names, end: str) -> Iterator[str]:
    blocks = []
    for key, reason, text in content.notes:
        if reason in PUBLISHED_NOTES:
            continue
        iri = names.iri(key)
        digest = sha256("\n".join((iri, reason, text)).encode()).hexdigest()
        blocks.append(_block(NOTE + digest, [
            (RDF + "type", f"<{PROCYON}Note>"), (DCTERMS + "subject", f"<{iri}>"),
            (PROCYON + "reason", literal(reason)), (RDFS + "comment", literal(text))], end))
    yield from sorted(blocks)


def _proofs(proofs: list[Proof], evidence: Evidence, end: str) -> Iterator[str]:
    prints = evidence.fingerprints
    for i in sorted(range(len(prints)), key=prints.__getitem__):
        premises = [f"<{_statement(graph, statement)}>"
                    for graph, statement, _ in evidence.premises(proofs[i])]
        pairs = [(RDF + "type", f"<{PROV}Activity>"),
                 (PROV + "qualifiedAssociation", f"<{ASSOCIATION}{proofs[i].rule}>")]
        pairs += [(PROV + "used", premise) for premise in dict.fromkeys(premises)]
        pairs += [(f"{RDF}_{n}", premise) for n, premise in enumerate(premises, 1)]
        yield _block(PROOF + prints[i], pairs, end)


def _statements(facts: list[Fact], names: Names, evidence: Evidence, end: str) -> Iterator[str]:
    for i in sorted(range(len(facts)), key=lambda i: _statement(evidence.names.graph, facts[i])):
        subject, predicate, target = facts[i]
        yield _block(_statement(evidence.names.graph, facts[i]), [
            (RDF + "subject", f"<{names.iri(subject)}>"),
            (RDF + "predicate", f"<{names.iri(predicate)}>"),
            (RDF + "object", f"<{names.iri(target)}>"),
            (PROV + "wasGeneratedBy", f"<{PROOF}{evidence.fingerprints[i]}>")], end)


def _statement(graph: str, statement: Fact | Value) -> str:
    """The name of a statement. A value can be long, so 16 digits of its digest stand for it."""
    subject, predicate, *end = statement
    if len(end) == 3:
        end = ["~" + sha256("\n".join(end).encode()).hexdigest()[:16]]
    return f"{STATEMENT}{graph}:{subject}:{predicate}:{end[0]}"
