"""What one graph says, in Explorer's identifiers, and its projection to a GraphFile."""

from collections.abc import Iterator
from dataclasses import dataclass, field
from itertools import chain
import json
from typing import Any

from .reasoner import Fact, Proof, Value
from .rules import WrittenRule
from .terms import Names

Note = tuple[str, str, str]


def canonical(value: Any) -> bytes:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()


@dataclass
class Content:
    """Call `arrange` once everything is added. Positions in proofs rely on the order it sets."""

    labels: dict[str, str] = field(default_factory=dict)
    descriptions: dict[str, str] = field(default_factory=dict)
    codes: dict[str, str] = field(default_factory=dict)
    # Class of each record that has one. Empty for definitions and conclusions.
    types: dict[str, str] = field(default_factory=dict)
    # Ontology only: class, relationship or rule.
    categories: dict[str, str] = field(default_factory=dict)
    # Ontology only: rules that aren't standard ones.
    rules: dict[str, WrittenRule] = field(default_factory=dict)
    # Subject, predicate, object.
    facts: list[Fact] = field(default_factory=list)
    # Subject, predicate, value, datatype, language.
    values: list[Value] = field(default_factory=list)
    # Subject, reason, text.
    notes: list[Note] = field(default_factory=list)
    # Conclusions only, one per fact.
    proofs: list[Proof] | None = None
    terms: list[str] = field(default_factory=list)

    def arrange(self) -> None:
        mentioned = set(chain.from_iterable(self.facts))
        mentioned.update(self.types.values(), (note[0] for note in self.notes))
        for subject, predicate, *_ in self.values:
            mentioned.update((subject, predicate))
        if self.proofs:
            mentioned.update(proof.rule for proof in self.proofs)
        self.terms = [*sorted(self.labels), *sorted(mentioned.difference(self.labels))]
        position = self.positions()

        def by_position(row: tuple) -> tuple:
            return position[row[0]], position[row[1]], *row[2:]

        def fact_order(fact: Fact) -> tuple[int, int, int]:
            return position[fact[0]], position[fact[1]], position[fact[2]]

        if self.proofs is None:
            self.facts.sort(key=fact_order)
        else:
            # Identifier order, like the one in which proofs count the conclusions they rest on.
            order = sorted(range(len(self.facts)), key=lambda i: fact_order(self.facts[i]))
            self.facts = [self.facts[i] for i in order]
            self.proofs = [self.proofs[i] for i in order]
        self.values.sort(key=by_position)
        self.notes.sort(key=lambda note: (position[note[0]], *note[1:]))

    def positions(self) -> dict[str, int]:
        return {term: i for i, term in enumerate(self.terms)}

    def counts(self) -> dict[str, int]:
        return {"items": len(self.labels), "facts": len(self.facts),
                "values": len(self.values), "notes": len(self.notes)}


def project(content: Content, names: Names) -> Iterator[bytes]:
    """The GraphFile as canonical JSON, one field at a time."""
    position = content.positions()
    declared = content.terms[:len(content.labels)]
    is_ontology = bool(content.categories)
    fields: dict[str, Any] = {
        "codes": lambda: {str(position[key]): text for key, text in content.codes.items()},
        "descriptions": lambda: {
            str(position[key]): text for key, text in content.descriptions.items()},
        "facts": lambda: [position[term] for term in chain.from_iterable(content.facts)],
        "labels": lambda: [content.labels[key] for key in declared],
        "notes": lambda: [[position[key], *rest] for key, *rest in content.notes],
        "terms": lambda: content.terms,
        "types": lambda: [] if is_ontology else [
            position[content.types[key]] if key in content.types else -1 for key in declared],
        "v": lambda: 1,
        "values": lambda: [
            [position[key], position[predicate], *rest]
            for key, predicate, *rest in content.values],
    }
    if is_ontology:
        fields["categories"] = lambda: [content.categories[key] for key in declared]
        fields["iris"] = lambda: [names.iri(key) for key in declared]
    if content.proofs is not None:
        fields["proofs"] = lambda: [
            [position[rule], records, ontology] if steps == 1
            else [position[rule], records, ontology, steps]
            for rule, records, ontology, steps in content.proofs]
    # One field at a time keeps only that field's copy in memory.
    opening = b"{"
    for name in sorted(fields):
        yield opening + canonical(name) + b":" + canonical(fields[name]())
        opening = b","
    yield b"}"
