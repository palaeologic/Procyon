"""Turn a configuration into files and a manifest. Activating them is up to the caller."""

from collections.abc import Callable, Iterable, Iterator, Mapping
from dataclasses import dataclass, replace
from datetime import datetime, timedelta
from itertools import chain
import re
from typing import Any

from pyoxigraph import Quad, Store as Dataset

from .config import Config, GraphConfig, default_iri, read_text
from .content import Content, project
from .derive import MOST_STEPS
from .errors import Problems, ReleaseError
from .ontology import Ontology, read_ontology
from .policy import Policy
from .rdf import Evidence, References, export
from .read import read
from .reasoner import VERSION, Proof, TooMany, fingerprint, infer
from .records import RecordReader
from .rules import Reader, WrittenRule, text_of
from .sentences import contradiction, shorten, why_not
from .shapes import Shapes
from .terms import SWITCHES, Names

# Takes a folder and the bytes for one file, and returns the file's name.
Put = Callable[[str, Iterable[bytes]], str]
Entry = dict[str, Any]

UNFINISHED = ("A chain of links goes on beyond the four that are calculated. "
              "Follow the recorded links to see the rest.")
CUT_SHORT = (f"More would follow here. Procyon stops where an explanation would need more than "
             f"{MOST_STEPS} steps.")


@dataclass
class Definitions:
    ontology: Ontology
    statements: list[Quad]
    entry: Entry


class Build:
    """With `renew`, a graph that says something new gets a new version by itself."""

    def __init__(self, config: Config, put: Put, released_at: str, live: list[Entry],
                 renew: bool = False) -> None:
        self._config = config
        self._put = put
        self._released_at = released_at
        self._live = {entry["id"]: entry for entry in live}
        self._renew = renew
        self._policy = Policy.load(config.policy)
        self._shapes = Shapes(config.shapes)
        self._names = Names(config.namespaces)
        self.left_out: dict[str, int] = {}
        self.unused: dict[str, dict[str, int]] = {}

    def run(self) -> dict[str, Any]:
        """Build and write every graph, and return the manifest."""
        ontologies = {graph.id: self._definitions(graph) for graph in self._config.ontologies}
        reserved = set(chain.from_iterable(
            each.ontology.content.labels for each in ontologies.values()))
        graphs = [each.entry for each in ontologies.values()]
        for graph in self._config.records:
            graphs += self._records(graph, ontologies[graph.ontology], reserved)
        return {
            "v": 1, "release": self._config.release, "validation": "passed",
            "shapes": self._shapes.sha256, "namespaces": self._config.namespaces,
            "graphs": graphs,
        }

    def _definitions(self, graph: GraphConfig) -> Definitions:
        problems = Problems()
        statements = list(chain.from_iterable(
            quads for _, quads in self._screened(graph, problems)))
        problems.stop_if_any()

        def own_rules(kinds: Mapping[str, str]) -> list[WrittenRule]:
            path = graph.own_rules
            return Reader(path.name, read_text(path), kinds).own_rules() if path else []

        ontology = read_ontology(
            graph.files[0].name if len(graph.files) == 1 else graph.id,
            list(dict.fromkeys(quad.triple for quad in statements)), self._names,
            self._config.rules, own_rules)
        content, declared = ontology.content, ontology.content.labels
        for iri, message in self._shapes.missing(graph.id, _dataset(statements)):
            if (key := self._names.id(iri)) in declared:
                content.notes.append((key, "missing", message))
        content.arrange()
        self._policy.check_texts(graph.id, chain(
            content.labels.values(), content.descriptions.values(), _texts(content),
            (text_of(written.rule) for written in content.rules.values())))
        self.left_out[graph.id] = ontology.left_out
        self.unused[graph.id] = ontology.unused
        return Definitions(ontology, statements, self._release(graph, content, []))

    def _records(self, graph: GraphConfig, definitions: Definitions,
                 reserved: set[str]) -> list[Entry]:
        problems = Problems()
        reader = RecordReader(graph.id, self._names, definitions.ontology, reserved, problems)
        dataset = _dataset(definitions.statements)
        for name, quads in self._screened(graph, problems):
            reader.read(name, _stored(quads, dataset))
        content = reader.finish()
        for iri, message in self._shapes.missing(graph.id, dataset):
            key = self._names.id(iri)
            # Definitions were validated on their own, so their notes are not repeated here.
            if key in content.labels:
                content.notes.append((key, "missing", message))
            elif key not in reserved:
                raise ReleaseError(f"{graph.id}: SHACL violation (1)")
        # The largest structure here, and nothing below needs it.
        del dataset, reader
        content.arrange()
        self._policy.check_texts(graph.id, _texts(content))
        records = self._release(graph, content, [definitions.entry])
        if graph.conclusions is None:
            return [records]
        sources = [records, definitions.entry]
        # Conclusions change with each of their sources, so their version names all of them.
        inferred = replace(graph.conclusions, source_at=records["sourceAt"],
                           version="+".join(source["version"] for source in sources))
        names = References(f"{inferred.id}@{inferred.version}",
                           *(f"{source['id']}@{source['version']}" for source in sources))
        conclusions, evidence = conclude(
            content, definitions.ontology, names, self._config.mapping)
        self._policy.check_texts(inferred.id, _texts(conclusions))
        return [records, self._release(inferred, conclusions, sources, evidence)]

    def _screened(self, graph: GraphConfig,
                  problems: Problems) -> Iterator[tuple[str, Iterator[Quad]]]:
        for file in graph.files:
            yield file.name, self._policy.screen(file.name, read(file, problems), problems)

    def _release(self, graph: GraphConfig, content: Content, sources: list[Entry],
                 evidence: Evidence | None = None) -> Entry:
        """Write one graph and describe it, or keep the live entry when nothing changed."""
        digest = self._put("graphs", project(content, self._names))

        def describe(graph: GraphConfig) -> Entry:
            iri = graph.iri or default_iri(graph.id, graph.version)
            entry: Entry = {
                "id": graph.id, "iri": iri, "origin": graph.origin, "role": graph.role,
                "kind": "Calculated" if evidence else "Original", "audience": graph.audience,
                "state": "released", "version": graph.version, "mapping": self._config.mapping,
                "sourceAt": graph.source_at, "counts": content.counts(), "sha256": digest,
                "rdf": self._put("rdf", export(content, self._names, iri, evidence)),
            }
            if evidence:
                entry["reasoner"] = VERSION
            return entry

        requires = [{"id": source["id"], "sha256": source["sha256"]} for source in sources]
        live = self._live.get(graph.id)
        entry = None
        if live and self._renew and not evidence:
            if digest == live["sha256"]:
                # The RDF also holds what Explorer doesn't show, such as the address of a record.
                entry = describe(replace(
                    graph, version=live["version"], source_at=live["sourceAt"]))
            if not entry or not _is_part(entry, live):
                entry = None
                graph = replace(graph, version=_new_version(graph.version, live))
        entry = entry or describe(graph)
        if live and live["version"] == entry["version"]:
            if not _is_part(entry, live):
                raise ReleaseError(
                    f"{graph.id}: changed since the live release but kept its version")
            # A new ontology changes nothing about a record graph but the digest it names.
            return {**live, "requires": requires}
        stale_at = (datetime.fromisoformat(self._released_at.replace("Z", "+00:00"))
                    + timedelta(days=self._config.fresh_days))
        entry.update(requires=requires, releasedAt=self._released_at,
                     staleAt=stale_at.strftime("%Y-%m-%dT%H:%M:%SZ"))
        if live:
            entry["before"] = {name: value for name, value in live.items() if name != "before"}
        return entry


def _is_part(entry: Entry, live: Entry) -> bool:
    return all(live.get(name) == value for name, value in entry.items())


def _new_version(wanted: str, live: Entry) -> str:
    """The version that a source states, or one made from it when that isn't new: 1.0, 1.0-2, …"""
    wanted = wanted[:56]
    used = [re.fullmatch(re.escape(wanted) + r"(?:-(\d+))?", entry["version"])
            for entry in (live, live.get("before", live))]
    numbers = [int(found[1] or 1) for found in used if found]
    return f"{wanted}-{max(numbers) + 1}" if numbers else wanted


def conclude(records: Content, ontology: Ontology, names: References,
             mapping: str) -> tuple[Content, Evidence]:
    """Conclusions as content, with the evidence for their RDF."""
    try:
        found = infer(records.facts, ontology.content.facts, ontology.rules, records.values,
                      ontology.own_rules, records.labels)
    except TooMany as error:
        graph = names.graph.partition("@")[0]
        raise ReleaseError(f"{graph}: {error}. Look at {_origin(ontology, error.rule)}") from None
    proofs = list(found.conclusions.values())
    content = Content(
        facts=list(found.conclusions), proofs=proofs,
        notes=[*((key, "limit", UNFINISHED) for key in found.unfinished),
               *((key, "limit", CUT_SHORT) for key in found.cut_short)])
    contradictions = found.contradictions
    del found, proofs
    content.arrange()
    proofs = content.proofs or []
    evidence = Evidence(names, records.facts, records.values, content.facts,
                        ontology.content.facts)
    # A fingerprint covers those of the conclusions it rests on, which all have fewer steps.
    for i in sorted(range(len(proofs)), key=[proof.steps for proof in proofs].__getitem__):
        evidence.fingerprints[i] = fingerprint(
            content.facts[i], proofs[i].rule, evidence.told(proofs[i]), mapping)
    if contradictions:
        notes = _contradictions(contradictions, records, ontology.content, evidence)
        content.notes += sorted(set(notes))
        content.arrange()
    return content, evidence


def _contradictions(found: list[tuple[str, Proof]], records: Content, ontology: Content,
                    evidence: Evidence) -> Iterator[tuple[str, str, str]]:
    def name(key: str) -> str:
        return shorten(records.labels.get(key) or ontology.labels[key])

    for record, proof in found:
        premises = [statement for _, statement in evidence.about_records(proof)]
        reason = ontology.rules[proof.rule].sentence if proof.rule in ontology.rules else why_not(
            ontology.facts[proof.ontology[0]] if proof.ontology else None, name)
        yield record, "contradiction", contradiction(premises, reason, name)


def _origin(ontology: Ontology, rule: str) -> str:
    """Where an operator can change what a rule does."""
    if rule in ontology.content.rules:
        return ontology.content.rules[rule].origin
    return next(f"the rule {name}" for name, rules in SWITCHES.items() if rule in rules)


def _texts(content: Content) -> Iterator[str]:
    return (note[-1] for note in content.notes)


def _dataset(quads: Iterable[Quad]) -> Dataset:
    dataset = Dataset()
    dataset.bulk_extend(Quad(quad.subject, quad.predicate, quad.object) for quad in quads)
    return dataset


def _stored(quads: Iterable[Quad], dataset: Dataset) -> Iterator[Quad]:
    """Pass statements on while also collecting them for SHACL."""
    batch: list[Quad] = []
    for quad in quads:
        batch.append(Quad(quad.subject, quad.predicate, quad.object))
        if len(batch) == 10_000:
            dataset.extend(batch)
            batch.clear()
        yield quad
    dataset.extend(batch)
