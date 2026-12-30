"""Turn RDF files of any kind into the sources of a release, for someone who just wants to look.

Release refuses whatever doesn't fit, because a publisher should decide about it. Draft decides
instead: what is a definition and what a record, which of several names to show, and what to
leave out. It counts what it left out, says why, and never prints any of it.
"""

from collections import Counter, defaultdict
from collections.abc import Collection, Iterable, Iterator
from datetime import datetime, timezone
import json
from pathlib import Path
import re
from sys import intern
from typing import Any
from urllib.parse import unquote

from pyoxigraph import BlankNode, Literal, NamedNode, RdfFormat, Triple, serialize

from .config import VERSION, is_origin, read_bytes
from .errors import ReleaseError
from .formats import read_any
from .policy import Policy
from .terms import (
    COMMON, DCTERMS, DIFFERENT, IDENTIFIER, OTHER_NAME, OWL, PROCYON, RDF, RDFS, RESERVED,
    SCHEMA, SKOS, STANDARD, STANDARD_IRIS, SUBCLASS, SWITCHES, XSD, Names)
from .text import is_too_long

OBO = "http://purl.obolibrary.org/obo/"
OBO_IN_OWL = "http://www.geneontology.org/formats/oboInOwl#"
DC = "http://purl.org/dc/elements/1.1/"
SCHEMA_ORG = ("https://schema.org/", "http://schema.org/")
SWRL = "http://www.w3.org/2003/11/swrl"
VARIABLE = SWRL + "#Variable"
GRAMMAR = (RDF, OWL, SWRL)
BUILT_IN = (*GRAMMAR, RDFS, XSD)

TYPE, SUBCLASS_OF, SUBPROPERTY_OF = RDF + "type", RDFS + "subClassOf", RDFS + "subPropertyOf"
SAME_CLASS, SAME_PROPERTY = OWL + "equivalentClass", OWL + "equivalentProperty"
CLASS_KINDS = {OWL + "Class", RDFS + "Class", OWL + "DeprecatedClass"}
PROPERTY_KINDS = {RDF + "Property", *(OWL + name for name in (
    "ObjectProperty", "DatatypeProperty", "AnnotationProperty", "OntologyProperty",
    "DeprecatedProperty", "FunctionalProperty", "InverseFunctionalProperty",
    "SymmetricProperty", "AsymmetricProperty", "TransitiveProperty", "ReflexiveProperty",
    "IrreflexiveProperty"))}
# Statements that show what both of their ends are, even if nothing declares them.
ENDS = {
    SUBCLASS_OF: ("class", "class"), SAME_CLASS: ("class", "class"),
    OWL + "disjointWith": ("class", "class"), SUBPROPERTY_OF: ("property", "property"),
    SAME_PROPERTY: ("property", "property"), OWL + "inverseOf": ("property", "property"),
    RDFS + "domain": ("property", "class"), RDFS + "range": ("property", "class"),
    OWL + "onProperty": ("", "property"), OWL + "someValuesFrom": ("", "class"),
}

# Axioms that aren't attached to any term.
WHOLE_AXIOMS = (OWL + "All", OWL + "NegativePropertyAssertion", SWRL + "#Imp")

# In order of preference. The first one that a term has gives its name, text or short code.
NAMES = (SKOS + "prefLabel", RDFS + "label", DCTERMS + "title", DC + "title",
         "http://xmlns.com/foaf/0.1/name", *(schema + "name" for schema in SCHEMA_ORG))
TEXTS = (OBO + "IAO_0000115", SKOS + "definition", DCTERMS + "description", DC + "description",
         *(schema + "description" for schema in SCHEMA_ORG), RDFS + "comment")
CODES = (SKOS + "notation", DCTERMS + "identifier", OBO_IN_OWL + "id", DC + "identifier",
         *(schema + "identifier" for schema in SCHEMA_ORG))
# What Release reads as a name, text or code can't stay an attribute when there is a second one.
FIXED = {*NAMES[:2], *TEXTS, *CODES[:2]}
ALSO_CALLED = STANDARD[OTHER_NAME].iri
OTHER_NAMES = {ALSO_CALLED, OBO + "IAO_0000118", OBO_IN_OWL + "hasExactSynonym",
               *(schema + "alternateName" for schema in SCHEMA_ORG)}
WORDY = {*NAMES, *TEXTS, *CODES, *OTHER_NAMES}
NOTE = SKOS + "note"
KIND_OF = SKOS + "broader"
WORDS = {
    KIND_OF: (SCHEMA[SUBCLASS].label, SCHEMA[SUBCLASS].description),
    NOTE: ("Comment", "More that the source says about the record."),
}

# Explorer lists every definition in one reply, so there is a limit to how many it can show.
MOST_CLASSES = 1500
UNFIT = "other statements that don't fit"
UNNAMED = "The source gives this record no name. This one comes from its address."
MENTIONED = "The source only mentions this record and says nothing about it."
# Refuses runs of letters that could be an amino-acid or a nucleotide sequence.
SEQUENCES = Path(__file__).with_name("sequences.json")
SHAPES = """\
# What every record must look like. Release refuses data that breaks a rule here, so this is the
# place for your own. docs/release.md explains shapes and shows more of them.
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix sh: <http://www.w3.org/ns/shacl#> .

[] a sh:PropertyShape ;
    sh:targetSubjectsOf rdfs:label ; sh:path rdfs:label ;
    sh:maxCount 1 ; sh:minLength 1 .
"""

# IRIs are kept as text, and blank nodes as text that starts with this.
BLANK = "_:"
Term = str | Literal


class Draft:
    """Call `read` for every file, then `arrange`, then `write`."""

    def __init__(self, policy: Policy) -> None:
        self._policy = policy
        # Everything the files say: subject, predicate, objects.
        self._about: dict[str, dict[str, list[Term]]] = defaultdict(lambda: defaultdict(list))
        # Each file, with the ontologies that it describes.
        self._files: list[tuple[Path, list[str]]] = []
        self._statements = 0
        self._allowed: dict[str, bool] = {}
        self._imports: set[str] = set()
        self._left: Counter[str] = Counter()
        self._classes: set[str] = set()
        self._properties: set[str] = set()
        # Ontologies, and every other term that is no record.
        self._others: dict[str, None] = {}
        self._axioms: set[str] = set()
        self._defined: set[str] = set()
        # Classes that are records here, with the vocabulary that each one comes from.
        self._kinds: dict[str, str] = {}
        self._records: set[str] = set()
        self._mentioned: set[str] = set()
        self._used: set[str] = set()
        self._shows_classes = False
        self.ontology: dict[Triple, None] = {}
        self.records: dict[Triple, None] = {}

    def read(self, path: Path) -> None:
        number = len(self._files)
        described: list[str] = []
        self._files.append((path, described))
        for quad in read_any(path):
            self._statements += 1
            subject, predicate = _plain(quad.subject, number), intern(quad.predicate.value)
            target = _plain(quad.object, number)
            if subject is None or target is None:
                self._left["statements about statements"] += 1
            elif subject.startswith(RESERVED) or str(target).startswith(f"<{RESERVED}"):
                self._left["statements from an earlier calculation by Procyon"] += 1
            elif not all(map(self._is_allowed, (subject, predicate, target))):
                self._left["statements that the policy prohibits, such as sequences"] += 1
            else:
                self._about[subject][predicate].append(target)
                if predicate == TYPE and target == OWL + "Ontology":
                    described.append(subject)
        if not self._statements:
            raise ReleaseError(f"{path.name}: holds no statements")

    def _is_allowed(self, term: Term) -> bool:
        if isinstance(term, Literal):
            return self._policy.allows(term.value)
        if term not in self._allowed:
            self._allowed[term] = (term not in self._policy.predicates
                                   and self._policy.allows(term))
        return self._allowed[term]

    # What is what

    def arrange(self, show: str | None = None) -> None:
        """Decide what to show. `show` is "classes", "instances" or None to choose what fits."""
        self._name_blank_nodes()
        self._sort_out()
        self._axioms = self._of_kind(WHOLE_AXIOMS)
        instances = {term for term in self._about if not term.startswith((BLANK, *BUILT_IN))}
        instances -= {*self._others, *self._classes, *self._properties, *STANDARD_IRIS}
        # Rules, their variables and other axioms can have an address, like a record.
        instances -= self._axioms | self._of_kind((SWRL,))
        self._counts = len(self._classes), len(self._properties), len(instances)
        if not self._classes and not instances:
            raise ReleaseError("There are no classes and no instances, so there is nothing to show")
        if show == "instances" and not instances or show == "classes" and not self._classes:
            raise ReleaseError(f"There are no {show} to show")
        # An ontology often names its authors as instances. They aren't what it is about.
        few = len(instances) * 10 < len(self._classes)
        self._shows_classes = show == "classes" or show is None and few
        self._chose = show is None
        self._records = self._current(self._classes if self._shows_classes else
                                      instances | self._concepts(instances))
        if not self._shows_classes:
            self._defined = self._definitions() - self._records
        self._classify(self._records & self._classes)
        self._unnamed = {record for record in self._records
                         if not self._choose(self._about.get(record, {}), NAMES)}
        for record in sorted(self._records):
            self._record(record)
        for record in sorted(self._mentioned):
            self._state(record, RDFS + "label", Literal(self._name(record)))
            self._state(record, PROCYON + "note", Literal(MENTIONED))
        self._define_classes()
        self._define_properties()

    def _of_kind(self, kinds: tuple[str, ...]) -> set[str]:
        """Everything with a class that starts with one of these."""
        return {term for term, said in self._about.items()
                if any(str(kind).startswith(kinds) for kind in said.get(TYPE, ()))}

    def _name_blank_nodes(self) -> None:
        """Give an address to each blank node that stands for a thing and not for OWL grammar."""
        counts: Counter[str] = Counter()
        names: dict[str, str] = {}
        for node, said in self._about.items():
            kinds = [kind for kind in said.get(TYPE, ()) if isinstance(kind, str)]
            if node.startswith(BLANK) and not (
                    any(kind.startswith(BUILT_IN) for kind in kinds)
                    or any(predicate.startswith(GRAMMAR) for predicate in said.keys() - {TYPE})):
                kind = _last_part(kinds[0]) if kinds else "Unnamed"
                counts[kind] += 1
                names[node] = f"file:///{kind}#{kind}_{counts[kind]}"
        if names:
            for said in self._about.values():
                for predicate, targets in said.items():
                    said[predicate] = [names.get(target, target) if isinstance(target, str)
                                       else target for target in targets]
            for node, name in names.items():
                self._about[name] = self._about.pop(node)

    def _sort_out(self) -> None:
        found = {"class": self._classes, "property": self._properties, "": set()}
        datatypes: dict[str, None] = {}

        def add(kind: str, term: Term) -> None:
            if isinstance(term, str) and not term.startswith((BLANK, *BUILT_IN)):
                found[kind].add(term)

        for subject, said in self._about.items():
            if subject in STANDARD_IRIS:
                continue
            for kind in said.get(TYPE, ()):
                if kind in CLASS_KINDS:
                    add("class", subject)
                elif kind in PROPERTY_KINDS:
                    add("property", subject)
                elif kind == RDFS + "Datatype":
                    datatypes[subject] = None
                elif kind == OWL + "Ontology":
                    self._others[subject] = None
                    self._imports.update(map(str, said.get(OWL + "imports", ())))
                else:
                    add("class", kind)
            for predicate in said.keys() & ENDS.keys():
                left, right = ENDS[predicate]
                add(left, subject)
                for target in said[predicate]:
                    add(right, target)
        self._others |= datatypes
        self._classes -= self._others.keys()
        self._properties -= self._classes

    def _current(self, terms: set[str]) -> set[str]:
        """Without terms that the source marks as no longer in use."""
        old = {term for term in terms if any(
            isinstance(value, Literal) and value.value in ("true", "1")
            for value in self._about.get(term, {}).get(OWL + "deprecated", ()))}
        self._left["terms that the source marks as obsolete"] += len(old)
        return terms - old

    # Instances, with classes as their definitions

    def _definitions(self) -> set[str]:
        """The classes to define. When there are too many, those that most instances need."""
        current = self._current(self._classes) | self._needed
        if len(current) <= MOST_CLASSES:
            return current
        types, kept = self._types, self._needed
        while len(kept) > MOST_CLASSES:
            types = Counter(dict(types.most_common(len(types) * 9 // 10)))
            kept = self._broader(types)
        self._left["classes that few or none of the instances belong to"] += (
            len(current) - len(kept))
        return kept

    def _broader(self, classes: Iterable[str]) -> set[str]:
        found = {term for term in classes if term in self._classes}
        queue = list(found)
        while queue:
            for wider in self._wider(queue.pop()):
                if wider in self._classes and wider not in found:
                    found.add(wider)
                    queue.append(wider)
        return found

    def _wider(self, term: str) -> Iterator[str]:
        """Broader classes that the source states in any way."""
        said = self._about.get(term, {})
        for expression in [*said.get(SUBCLASS_OF, ()), *said.get(SAME_CLASS, ())]:
            for link, target in self._parts(expression):
                if link == SUBCLASS_OF and isinstance(target, str) and target != term:
                    yield target

    def _concepts(self, instances: set[str]) -> set[str]:
        """Classes that an instance links to, and nothing belongs to. They become records too.

        A sample often links to a class of cells in a published ontology. As a definition, that
        class couldn't be on the graph.
        """
        self._types = Counter(
            term for record in instances for kind in self._about[record].get(TYPE, ())
            for link, term in self._parts(kind) if link == SUBCLASS_OF)
        self._needed = self._broader(self._types)
        linked = {term for record in instances for predicate, targets in self._about[record].items()
                  for target in targets
                  for link, term in ([(predicate, target)] if predicate != TYPE
                                     else self._parts(target))
                  if link not in (TYPE, SUBCLASS_OF) and term in self._classes}
        ends = {target for term in self._properties for side in ("domain", "range")
                for target in self._about.get(term, {}).get(RDFS + side, ())
                if isinstance(target, str)}
        return self._broader(linked - self._needed) - self._needed - self._broader(ends)

    def _classify(self, records: Collection[str]) -> None:
        """Classes that are records need a class themselves: the vocabulary they come from."""
        groups = {record: _vocabulary(record) for record in records}
        for record, (address, name) in groups.items():
            self._kinds[record] = address
        self._groups = {address: name for address, name in groups.values()}
        if len(self._groups) == 1:
            self._groups = {address: "Class" for address in self._groups}

    # Statements

    def _record(self, record: str) -> None:
        said = self._about.get(record, {})
        self._words(record, said)
        if record in self._kinds:
            self._state(record, TYPE, self._kinds[record])
        for predicate, targets in said.items():
            for target in targets:
                if predicate == TYPE:
                    self._type(record, target)
                elif predicate in (SUBCLASS_OF, SAME_CLASS):
                    self._broaden(record, target)
                elif predicate not in WORDY:
                    self._say(record, predicate, target)

    def _words(self, record: str, said: dict[str, list[Term]]) -> None:
        """One name, one text and one code. Further ones stay as other names and comments."""
        name = self._name(record)
        self._state(record, RDFS + "label", Literal(name))
        self._left[UNFIT] += sum(isinstance(target, str) for predicate in said
                                 if predicate in WORDY for target in said[predicate])
        # If hardly any record has a name, a note on each of them says nothing new.
        if record in self._unnamed and len(self._unnamed) * 2 <= len(self._records):
            self._state(record, PROCYON + "note", Literal(UNNAMED))
        for order, first, further in ((NAMES, RDFS + "label", ALSO_CALLED),
                                      (TEXTS, DCTERMS + "description", NOTE),
                                      (CODES, DCTERMS + "identifier", ALSO_CALLED)):
            for i, (predicate, text) in enumerate(self._choose(said, order)):
                if i == 0 and order is not NAMES:
                    self._state(record, first, Literal(self._cut(text.value)))
                elif i > 0 and predicate in FIXED:
                    if text.value != name:
                        self._used.add(further)
                        self._state(record, further, self._literal(text, words=True))
                elif i > 0:
                    self._say(record, predicate, text)
        if not self._choose(said, CODES) and (code := _obo_code(record)):
            self._state(record, DCTERMS + "identifier", Literal(code))
        for predicate in OTHER_NAMES & said.keys():
            for text in said[predicate]:
                if isinstance(text, Literal) and text.value.strip() and text.value != name:
                    self._state(record, ALSO_CALLED, self._literal(text, words=True))

    def _type(self, record: str, kind: Term) -> None:
        if record in self._kinds or kind in (OWL + "NamedIndividual", OWL + "Thing"):
            return
        parts = list(self._parts(kind))
        if not parts:
            self._left_owl()
        for link, target in parts:
            if link != SUBCLASS_OF:
                self._say(record, link, target)
            elif target in self._defined:
                self._state(record, TYPE, target)

    def _broaden(self, record: str, expression: Term) -> None:
        """For a class that is a record: links to broader classes, and to what it always has."""
        parts = list(self._parts(expression))
        if not parts:
            self._left_owl()
        for link, target in parts:
            if link != SUBCLASS_OF:
                self._say(record, link, target)
            elif target in self._records and target != record:
                self._say(record, KIND_OF, target)

    def _parts(self, expression: Term) -> Iterator[tuple[str, Term]]:
        """What a class expression says about everything it covers: broader classes and links."""
        if not isinstance(expression, str):
            return
        if not expression.startswith(BLANK):
            if not expression.startswith(BUILT_IN):
                yield SUBCLASS_OF, expression
            return
        said = self._about.get(expression, {})
        for members in said.get(OWL + "intersectionOf", ()):
            for member in self._members(members):
                yield from self._parts(member)
        for link in said.get(OWL + "onProperty", ()):
            at_least = any(isinstance(count, Literal) and count.value not in ("", "0")
                           for name in ("minQualifiedCardinality", "qualifiedCardinality")
                           for count in said.get(OWL + name, ()))
            for name in ("someValuesFrom", "hasValue", *(["onClass"] if at_least else [])):
                for target in said.get(OWL + name, ()):
                    if (isinstance(link, str) and not link.startswith(BLANK)
                            and not str(target).startswith((BLANK, *BUILT_IN))):
                        yield link, target

    def _members(self, node: Term) -> Iterator[Term]:
        seen = set()
        while isinstance(node, str) and node not in seen and node in self._about:
            seen.add(node)
            yield from self._about[node].get(RDF + "first", ())
            node = next(iter(self._about[node].get(RDF + "rest", ())), RDF + "nil")

    def _say(self, record: str, predicate: str, target: Term) -> None:
        """One link or attribute, in a form that Release accepts, or a reason to leave it out."""
        common = STANDARD_IRIS.get(predicate)
        if (predicate.startswith((OWL, RDF)) or common) and common not in (*COMMON, DIFFERENT):
            if predicate not in (OWL + "deprecated", OWL + "versionInfo"):
                self._left_owl()
            return
        if predicate in self._classes or predicate == RDFS + "isDefinedBy":
            self._left[UNFIT] += 1
        elif isinstance(target, Literal):
            if common:
                self._left[UNFIT] += 1
            elif target.value.strip():
                self._used.add(predicate)
                self._state(record, predicate, self._literal(target))
        elif target.startswith(BLANK):
            self._left["lists and other parts without a name"] += 1
        elif target in self._records or common or not self._is_known(target) and (
                self._is_link(predicate) or _split(target)[0] == _split(record)[0]):
            if target.startswith(BUILT_IN) or common and self._is_known(target) and (
                    target not in self._records):
                self._left[UNFIT] += 1
                return
            if target not in self._records:
                self._mentioned.add(target)
            self._used.add(predicate)
            self._state(record, predicate, target)
        else:
            # It leads to something that isn't a record here, so its name has to do.
            self._used.add(predicate)
            text = self._name(target) if self._is_known(target) else target
            self._state(record, predicate, Literal(self._cut(text)))

    def _is_known(self, term: str) -> bool:
        return (term in self._about or term in self._classes or term in self._properties)

    def _is_link(self, predicate: str) -> bool:
        said = self._about.get(predicate, {})
        return (OWL + "ObjectProperty" in said.get(TYPE, ())
                or any(target in self._classes for target in said.get(RDFS + "range", ())))

    def _left_owl(self) -> None:
        self._left["OWL statements that a graph of records can't show"] += 1

    # Definitions

    def _define_classes(self) -> None:
        for address, name in sorted(self._groups.items()):
            self._define(address, RDFS + "Class", name, "A class that the source describes. It is "
                         "a record here, so that it can be on the graph.")
        for term in sorted(self._defined):
            self._describe(term, RDFS + "Class")
            for wider in self._wider(term):
                if wider in self._defined:
                    self._define_as(term, SUBCLASS_OF, wider)
            for same in self._about.get(term, {}).get(SAME_CLASS, ()):
                if same in self._defined and same != term:
                    self._define_as(same, SUBCLASS_OF, term)
            self._copy_axioms(term)
        for node in sorted(self._axioms):
            if self._shows_classes:
                self._left_owl()
            else:
                self._copy(node)

    def _define_properties(self) -> None:
        notes = {term for term in self._properties
                 if set(self._about.get(term, {}).get(TYPE, ())) <= {OWL + "AnnotationProperty"}}
        shown = self._used - STANDARD_IRIS.keys()
        if not self._shows_classes:
            shown |= self._current(self._properties - notes - FIXED - OTHER_NAMES)
        for term in sorted(shown):
            self._describe(term, RDF + "Property")
            said = self._about.get(term, {})
            for wider in [*said.get(SUBPROPERTY_OF, ()), *said.get(SAME_PROPERTY, ())]:
                if wider in shown and wider != term:
                    self._define_as(term, SUBPROPERTY_OF, wider)
            for same in said.get(SAME_PROPERTY, ()):
                if same in shown and same != term:
                    self._define_as(same, SUBPROPERTY_OF, term)
            for side in (RDFS + "domain", RDFS + "range"):
                for end in said.get(side, ()):
                    if end in self._defined or side == RDFS + "range" and str(end).startswith(XSD):
                        self._define_as(term, side, end)
                    elif end in (RDFS + "Literal", RDF + "langString", RDF + "PlainLiteral"):
                        self._define_as(term, side, XSD + "string")
            if not self._shows_classes:
                self._copy_axioms(term)

    def _describe(self, term: str, kind: str) -> None:
        said = self._about.get(term, {})
        names, texts = self._choose(said, NAMES), self._choose(said, TEXTS)
        text = texts[0][1].value if texts else ""
        if not texts and self._has_words(term):
            text = WORDS[term][1]
        self._define(term, kind, self._name(term), text)
        self._left["further names and texts of classes and links"] += (
            max(len(names) - 1, 0) + max(len(texts) - 1, 0))

    def _define(self, term: str, kind: str, name: str, text: str) -> None:
        self._define_as(term, TYPE, kind)
        self._define_as(term, RDFS + "label", Literal(self._cut(name)))
        if text:
            self._define_as(term, RDFS + "comment", Literal(self._cut(text)))

    def _copy_axioms(self, term: str) -> None:
        """Pass on what else OWL says about a definition. Release decides what it can use."""
        for predicate, targets in self._about.get(term, {}).items():
            for target in targets:
                if (predicate.startswith(OWL) and predicate not in (
                        OWL + "deprecated", OWL + "versionInfo")
                        or predicate == TYPE and target in PROPERTY_KINDS
                        or predicate in ENDS and str(target).startswith(BLANK)):
                    self._define_as(term, predicate, target)
                    self._copy(target)

    def _copy(self, node: Term) -> None:
        """An axiom or a blank node, and all that hangs on it. Records only give their names."""
        queue, seen = [node], set()
        while queue:
            node = queue.pop()
            if isinstance(node, str) and VARIABLE in self._about.get(node, {}).get(TYPE, ()):
                self._define_as(node, TYPE, VARIABLE)
            elif isinstance(node, str) and node in self._records:
                self._define_as(node, RDFS + "label", Literal(self._name(node)))
            if node in seen or not isinstance(node, str) or not (
                    node.startswith(BLANK) or node in self._axioms):
                continue
            seen.add(node)
            for predicate, targets in self._about.get(node, {}).items():
                for target in targets:
                    self._define_as(node, predicate, target)
                    queue.append(target)

    # Words

    def _name(self, term: str) -> str:
        """The name that the source gives, or one made from the address."""
        if found := self._choose(self._about.get(term, {}), NAMES):
            return self._cut(found[0][1].value.strip())
        if self._has_words(term):
            return WORDS[term][0]
        name = _obo_code(term) or re.sub(r"[_\s]+", " ", unquote(_last_part(term))).strip()
        if term in self._properties or term in self._classes or term in self._used:
            name = _sentence(name)
        return self._cut(name) if name and self._policy.allows(name) else "Unnamed"

    def _has_words(self, term: str) -> bool:
        """In a plain SKOS vocabulary, "broader" means more than "kind of"."""
        return term in WORDS and (term != KIND_OF or bool(self._kinds))

    @staticmethod
    def _choose(said: dict[str, list[Term]], order: Collection[str]) -> list[tuple[str, Literal]]:
        """Every such text, best first: English or without a language, then in this order."""
        found = [(predicate, text) for predicate in order for text in said.get(predicate, ())
                 if isinstance(text, Literal) and text.value.strip()]
        return sorted(found, key=lambda one: "" if (one[1].language or "en").startswith("en")
                      else one[1].language or "")

    def _literal(self, text: Literal, words: bool = False) -> Literal:
        value, datatype = self._cut(text.value), text.datatype.value
        if text.language:
            return Literal(value, language=text.language)
        if (words or value != text.value or datatype == XSD + "string"
                or not datatype.startswith(XSD) or not IDENTIFIER.fullmatch(datatype[len(XSD):])):
            return Literal(value)
        return text

    def _cut(self, text: str) -> str:
        if not is_too_long(text):
            return text
        self._left["ends of very long texts"] += 1
        return text[:2000].rstrip() + "…"

    def _state(self, subject: str, predicate: str, target: Term) -> None:
        self.records[_triple(subject, predicate, target)] = None

    def _define_as(self, subject: str, predicate: str, target: Term) -> None:
        self.ontology[_triple(subject, predicate, target)] = None

    # Files

    def write(self, folder: Path, policy: Path, own_rules: Path | None = None) -> dict[str, str]:
        """Write the sources of a release. Returns the title and the record to start from."""
        if folder.exists() and any(folder.iterdir()):
            raise ReleaseError(f"{folder.name}: this folder isn't empty")
        folder.mkdir(parents=True, exist_ok=True)
        prefixes = {"dcterms": DCTERMS, "owl": OWL, "procyon": PROCYON, "rdf": RDF, "rdfs": RDFS,
                    "skos": SKOS, "xsd": XSD}
        for name, statements in (("ontology.ttl", self.ontology), ("records.ttl", self.records)):
            serialize(statements, str(folder / name), RdfFormat.TURTLE, prefixes=prefixes)
        (folder / "policy.json").write_bytes(policy.read_bytes())
        (folder / "shapes.ttl").write_text(SHAPES, encoding="utf-8")
        title, version = self._title()
        namespaces = self._namespaces()
        now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        config: dict[str, Any] = {
            "v": 1, "release": "draft", "mapping": "1", "namespaces": namespaces,
            "policy": "policy.json", "shapes": "shapes.ttl",
            "rules": list(SWITCHES), "freshDays": 365,
            "graphs": [
                {"id": "definitions", "role": "ontology", "origin": "Definitions",
                 "audience": "everyone", "version": version, "sourceAt": now,
                 "files": [{"path": "ontology.ttl"}]},
                {"id": "records", "role": "records", "origin": title, "audience": "everyone",
                 "version": version, "sourceAt": now, "ontology": "definitions",
                 "files": [{"path": "records.ttl"}],
                 "conclusions": {"id": "calculated", "origin": "Calculated by Procyon"}},
            ],
        }
        if own_rules:
            (folder / own_rules.name).write_bytes(read_bytes(own_rules))
            config["graphs"][0]["ownRules"] = own_rules.name
        (folder / "release.json").write_text(
            json.dumps(config, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        return {"title": title, "start": Names(namespaces).id(self._start())}

    def _title(self) -> tuple[str, str]:
        """What each source calls itself, or the name of its file, and the first version."""
        titles: dict[str, None] = {}
        versions: list[str] = []
        for path, described in self._files:
            said = [self._about[ontology] for ontology in described]
            names = [name.value for one in said for _, name in self._choose(one, NAMES)[:1]]
            versions += [value.value for one in said for value in one.get(OWL + "versionInfo", ())
                         if isinstance(value, Literal) and VERSION.fullmatch(value.value)]
            title = " ".join((names[0] if names else path.stem).split())
            titles[title if len(title) < 58 else title[:56].rstrip() + "…"] = None
        first, *others = titles
        title = " and ".join((first, *others)) if len(others) < 2 else (
            f"{first} and {len(others)} more")
        return title if is_origin(title) else "Your data", versions[0] if versions else "1"

    def _namespaces(self) -> dict[str, str]:
        """Those whose terms keep a readable identifier. In any other, each gets a digest."""
        spaces: dict[str, set[str]] = defaultdict(set)
        for term in {*self._records, *self._mentioned, *self._used, *self._classes,
                     *self._properties, *self._groups}:
            namespace, name = _split(term)
            if name and not term.startswith(BUILT_IN):
                spaces[namespace].add(name)
        found: dict[str, str] = {}
        taken = set(STANDARD)
        for namespace, names in sorted(spaces.items(), key=lambda one: (-len(one[1]), one[0])):
            if len(found) < 50 and taken.isdisjoint(names) and not namespace.startswith(RESERVED):
                found[namespace] = ""
                taken |= names
        return found

    def _start(self) -> str:
        """A good first example: the record with the most different kinds of links."""
        kinds: dict[str, set[tuple[str, bool]]] = defaultdict(set)
        counts: Counter[str] = Counter()
        for triple in self.records:
            subject, predicate, target = triple
            if isinstance(target, NamedNode) and predicate.value != TYPE:
                for end, arrives in ((subject.value, False), (target.value, True)):
                    kinds[end].add((predicate.value, arrives))
                    counts[end] += 1
        shown = self._records | self._mentioned
        return min(shown, key=lambda term: (-len(kinds[term]), abs(counts[term] - 12), term))

    def report(self) -> Iterator[str]:
        """What a person should know, without anything from the data."""
        classes, properties, instances = self._counts
        yield (f"Read {_many(self._statements, 'statement')} from "
               f"{_many(len(self._files), 'file')}: {_many(classes, 'class', 'classes')}, "
               f"{_many(properties, 'relationship or attribute', 'relationships and attributes')} "
               f"and {_many(instances, 'instance')}.")
        if classes and instances and self._chose:
            shown, other = (("classes", "instances") if self._shows_classes
                            else ("instances", "classes"))
            yield f"Showing the {shown}. To see the {other} instead, add: --show {other}"
        else:
            yield f"Showing the {'classes' if self._shows_classes else 'instances'}."
        if self._unnamed:
            yield (f"{_many(len(self._unnamed), 'record')} without a name in the source got one "
                   "from the address.")
        if self._imports:
            yield (f"It asks for {_many(len(self._imports), 'other ontology', 'other ontologies')} "
                   "(owl:imports). Procyon downloads nothing. To include them, download them "
                   "yourself and add the files to the command.")
        left = [(count, reason) for reason, count in self._left.most_common() if count]
        if left:
            yield "Left out:"
            yield from (f"  {count:>7,} {reason}" for count, reason in left)


def draft(files: Iterable[Path], folder: Path, show: str | None = None,
          policy: Path | None = None) -> tuple[dict[str, str], list[str]]:
    """Write the sources of a release into `folder`. Returns its title and start, and a report."""
    result = Draft(Policy.load(policy or SEQUENCES))
    own_rules = []
    for file in files:
        if file.suffix.lower() == ".rules":
            own_rules.append(file)
        else:
            result.read(file)
    if len(own_rules) > 1:
        raise ReleaseError(f"{own_rules[1].name}: put all your rules into one file")
    result.arrange(show)
    return result.write(folder, policy or SEQUENCES, *own_rules), list(result.report())


def _plain(term: object, file: int) -> Term | None:
    if isinstance(term, NamedNode):
        return intern(term.value)
    if isinstance(term, BlankNode):
        # Two files may use the same name for different blank nodes.
        return f"{BLANK}f{file}-{term.value}"
    return term if isinstance(term, Literal) else None


def _triple(subject: str, predicate: str, target: Term) -> Triple:
    return Triple(_node(subject), NamedNode(predicate),
                  _node(target) if isinstance(target, str) else target)


def _node(term: str) -> NamedNode | BlankNode:
    return BlankNode(term[len(BLANK):]) if term.startswith(BLANK) else NamedNode(term)


def _split(iri: str) -> tuple[str, str]:
    """Namespace and name. The name is empty if it can't be an identifier."""
    end = max(iri.rfind("#"), iri.rfind("/"), iri.rfind(":")) + 1
    return iri[:end], iri[end:] if IDENTIFIER.fullmatch(iri[end:]) else ""


def _last_part(iri: str) -> str:
    return re.split(r"[#/:]", iri.rstrip("#/:"))[-1] or iri


def _obo_code(iri: str) -> str:
    """The way biologists write it: CL:0000084."""
    found = re.fullmatch(re.escape(OBO) + r"([A-Za-z]+)_(\d+)", iri)
    return f"{found[1]}:{found[2]}" if found else ""


def _vocabulary(iri: str) -> tuple[str, str]:
    """Where a class comes from, such as GO in an ontology that takes terms from others."""
    namespace, name = iri[:len(iri) - len(_last_part(iri))], _last_part(iri)
    if found := re.fullmatch(r"([A-Za-z]+)[_:]\d+", name):
        return namespace + found[1] + "_", found[1]
    return namespace, re.sub(r"\.\w+$", "", _last_part(namespace)) or "Class"


# Where a word starts in hasTargetCell, mRNALevel and CD4Positive, but not in IgG or TNFalpha.
NEW_WORD = re.compile(r"(?<=[a-z]{2})(?=[A-Z])|(?<=[A-Z][a-z])(?=[A-Z][a-z]{2})|(?<=[A-Z0-9])"
                      r"(?=[A-Z][a-z]{3})(?!.(?:alpha|beta|gamma|delta|kappa|lambda))")


def _sentence(name: str) -> str:
    """hasTargetCell becomes "Has target cell"."""
    words = NEW_WORD.sub(" ", name).split()
    lower = [word.lower() if re.fullmatch(r"[A-Z][a-z]+", word) else word for word in words[1:]]
    first = words[0][0].upper() + words[0][1:] if words and words[0][1:].islower() else (
        words[0] if words else "")
    return " ".join([first, *lower])


def _many(count: int, one: str, many: str | None = None) -> str:
    return f"{count:,} {one if count == 1 else many or one + 's'}"
