"""Writes Django models and their records as N-Triples, which Procyon opens as a graph.

A model becomes a class, a field an attribute, a foreign key a link and a row a record. Rows are
read one after another in the order of their keys. The number of queries depends on the models and
never on the rows.
"""

from collections import Counter
from collections.abc import Iterable, Iterator
from contextlib import closing
import inspect
import re
from typing import Any
from urllib.parse import quote

from django.apps import apps
from django.db import connections, models
from django.db.models import Exists, F, OuterRef, Subquery, Value
from django.db.models.functions import Cast, Replace
from django.utils.html import strip_tags

from .choice import Choice, Model, label
from .values import XSD, datatype, literals, quoted

OWL = "http://www.w3.org/2002/07/owl#"
TYPE = "<http://www.w3.org/1999/02/22-rdf-syntax-ns#type>"
LABEL, COMMENT, DOMAIN, RANGE, SUBCLASS = (
    f"<http://www.w3.org/2000/01/rdf-schema#{name}>"
    for name in ("label", "comment", "domain", "range", "subClassOf"))
TITLE, CODE, DESCRIPTION = (
    f"<http://purl.org/dc/terms/{name}>" for name in ("title", "identifier", "description"))
OTHER_NAME = "<http://www.w3.org/2004/02/skos/core#altLabel>"

# Text that Procyon shows in a place of its own and not among the attributes.
PLACES = {"description": DESCRIPTION, **dict.fromkeys(
    ("aliases", "alternative_names", "also_known_as", "other_names", "synonyms"), OTHER_NAME)}
# A unique field with such a name holds what people know a record by.
CODES = re.compile(
    r"(^|_)(accession|barcode|code|identifier|reference|sku|symbol)(_|$)"
    r"|(catalogu?e?|inventory|serial)_(number|no)$")
NAMES = ("name", "title", "label")
TEXT = (models.CharField, models.TextField)

NOT_EXPORTED = "they lead to models that aren't exported"
BINARY = "they hold binary data"
UNFIT = "Procyon has no form for this kind of field"

BATCH = 2000
LONGEST_NAME = 200
# SQLite can't join more than 64 tables. A name that follows more foreign keys isn't used.
MOST_JOINS = 40


class Kind:
    """One exported model, and what each of its fields becomes."""

    def __init__(self, model: Model, choice: Choice) -> None:
        self.model, options = model, model._meta
        self.broader = [parent for parent in _ancestors(model) if parent in choice.models]
        self.attributes: list[Any] = []
        self.placed: list[Any] = []
        self.links: list[Any] = []
        self.many: list[Any] = []
        self.generic: list[Any] = []
        # A generic foreign key consists of two fields that mean nothing alone.
        parts: set[Any] = set()
        for field in options.private_fields:
            if hasattr(field, "ct_field"):
                pair = {options.get_field(field.ct_field), options.get_field(field.fk_field)}
                parts |= pair
                if choice.hidden.isdisjoint({field, *pair}) and all(map(self.owns, pair)):
                    self.generic.append(field)
        for field in options.concrete_fields:
            if field in choice.hidden or field in parts or _is_only_a_key(field):
                continue
            if field.is_relation:
                self._add_link(field, self.links, choice)
            elif not datatype(field):
                choice.leave_out(BINARY if isinstance(field, models.BinaryField) else UNFIT,
                                 f"{label(field)} ({type(field).__name__})")
            elif field.name in PLACES and datatype(field) == "string" and (
                    isinstance(field, TEXT) or PLACES[field.name] == OTHER_NAME):
                self.placed.append(field)
            else:
                self.attributes.append(field)
        for field in options.many_to_many:
            if field in choice.hidden or not self.owns(field):
                continue
            # Packages such as django-taggit have fields that only look like one.
            if isinstance(field, models.ManyToManyField):
                self._add_link(field, self.many, choice)
            else:
                choice.leave_out(UNFIT, f"{label(field)} ({type(field).__name__})")
        codes = [field for field in self.attributes if isinstance(field, TEXT)
                 and _is_unique(field) and (CODES.search(field.name)
                                            or isinstance(field, models.SlugField))]
        self.code = min(codes, key=lambda field: not CODES.search(field.name), default=None)
        # What to call a record without `str()`. A phone number is a short text too, so any other
        # field than a name only counts if the model says nothing about names.
        self.has_str = model.__str__ is not models.Model.__str__
        self.names = sorted(
            (field for field in self.attributes if isinstance(field, TEXT) and not field.choices
             and (field.name in NAMES
                  or isinstance(field, models.CharField) and not self.has_str)),
            key=lambda field: field.name not in NAMES)
        self.unread = [field for field in options.concrete_fields
                       if field in choice.hidden and not field.primary_key]

    def _add_link(self, field: Any, links: list[Any], choice: Choice) -> None:
        target = _target(field)._meta.label
        if field.many_to_many and not choice.hidden.isdisjoint(_ends(field)):
            # The direct link would tell what the table in between says.
            target = f"through {field.remote_field.through._meta.label}"
        elif _target(field) in choice.models:
            links.append(field)
            return
        choice.leave_out(NOT_EXPORTED, f"{label(field)} ({target})")

    def owns(self, field: Any) -> bool:
        """What it inherits belongs to the broader class, if that one is exported too."""
        return field.model not in self.broader


class Export:
    """Call `definitions` once and `records` for each model. Both give whole lines."""

    def __init__(self, choice: Choice, base: str) -> None:
        self.base = base
        self.kinds = {model: Kind(model, choice) for model in choice.models}
        used = Counter(model.__name__ for model in apps.get_models())
        self._clashing = {name for name, count in used.items() if count > 1}
        # A record has one address, whichever of its tables a foreign key leads to.
        self._nodes = {model: f"<{base}id/{self._name([model, *kind.broader][-1])}-"
                       for model, kind in self.kinds.items()}
        self.counts: Counter[str] = Counter()
        self.links = 0
        # Links to records that aren't there or that nobody should see, by field.
        self.lost: Counter[str] = Counter()
        # Records whose own name isn't used, by model and by what it would have shown.
        self.renamed: Counter[tuple[str, str]] = Counter()

    def _name(self, model: Model) -> str:
        """The name of its class. The app goes first when another app uses the same name."""
        name = model.__name__
        return f"{model._meta.app_label}_{name}" if name in self._clashing else name

    def _term(self, model: Model, field: Any = None) -> str:
        return f"<{self.base}terms#{self._name(model)}{f'_{field.name}' if field else ''}>"

    def _predicate(self, kind: Kind, field: Any) -> str:
        return self._term(kind.model if kind.owns(field) else field.model, field)

    def _node(self, model: Model, key: Any) -> str:
        # `quote` never leaves a comma, so one can stand between the parts of a composite key.
        parts = key if isinstance(key, tuple) else (key,)
        return self._nodes[model] + ",".join(quote(str(part), safe="") for part in parts) + ">"

    # Definitions

    def definitions(self, title: str, version: str) -> Iterator[str]:
        yield _state(f"<{self.base}>", [
            f"{TYPE} <{OWL}Ontology>", f"{TITLE} {quoted(title)}",
            f"<{OWL}versionInfo> {quoted(version)}"])
        shared = Counter(_words(model._meta) for model in self.kinds)
        for model, kind in self.kinds.items():
            name, domain = _words(model._meta), f"{DOMAIN} {self._term(model)}"
            if shared[name] > 1:
                name += f" ({model._meta.app_config.verbose_name})"
            yield _define(self._term(model), "Class", name, _about(model),
                          *(f"{SUBCLASS} {self._term(parent)}" for parent in kind.broader[:1]))
            for field in filter(kind.owns, kind.attributes):
                yield _define(self._term(model, field), "DatatypeProperty", _words(field),
                              _help(field), domain, f"{RANGE} <{XSD}{datatype(field)}>")
            for field in filter(kind.owns, [*kind.links, *kind.many]):
                yield _define(self._term(model, field), "ObjectProperty", _words(field),
                              _help(field), domain, f"{RANGE} {self._term(_target(field))}")
            for field in kind.generic:
                yield _define(self._term(model, field), "ObjectProperty",
                              _sentence(field.name.replace("_", " ")), "", domain)

    # Records

    def records(self, kind: Kind) -> Iterator[str]:
        """Every record of a model with its attributes and links, then links between tables."""
        attributes = [(field.attname, self._predicate(kind, field), literals(field))
                      for field in kind.attributes]
        attributes += [(field.attname, PLACES[field.name], literals(field))
                       for field in kind.placed]
        if kind.code:
            attributes.append((kind.code.attname, CODE, literals(kind.code)))
        links = [(field.attname, _alias(field), self._predicate(kind, field), _target(field),
                  label(field)) for field in kind.links]
        type_ = f"{TYPE} {self._term(kind.model)}"
        for record, name in self._named(kind):
            said = [type_, f"{LABEL} {quoted(name)}"]
            for attname, predicate, write in attributes:
                for literal in write(getattr(record, attname)):
                    said.append(f"{predicate} {literal}")
            for attname, alias, predicate, target, field in links:
                if (key := getattr(record, alias)) is not None:
                    said.append(f"{predicate} {self._node(target, key)}")
                    self.links += 1
                elif getattr(record, attname) is not None:
                    self.lost[field] += 1
            self.counts[kind.model._meta.label] += 1
            yield _state(self._node(kind.model, record.pk), said)
        for field in kind.many:
            yield from self._many(kind, field)
        for field in kind.generic:
            yield from self._generic(kind, field)

    @staticmethod
    def _rows(model: Model) -> models.QuerySet:
        """What the model's own manager shows, as `dumpdata` does, always in the same order."""
        rows = model._default_manager.using(model._default_manager.db)
        return rows.select_related(None).prefetch_related(None).defer(None).order_by("pk")

    def _many(self, kind: Kind, field: Any) -> Iterator[str]:
        """The links of a many-to-many field, straight from the table that holds them."""
        start, end = _ends(field)
        rows = _filled(self._rows(field.remote_field.through), start, end).annotate(
            start_key=_key(start), end_key=_key(end))
        # A table with more columns can hold the same two records twice.
        columns = ("start_key", "end_key", start.attname, end.attname)
        pairs = rows.order_by(*columns).values_list(*columns).distinct()
        yield from self._link(kind, field, _target(field), pairs.iterator(BATCH))

    def _generic(self, kind: Kind, field: Any) -> Iterator[str]:
        """A generic foreign key can lead to any model, so each one that it uses is asked."""
        type_field, key = map(kind.model._meta.get_field, (field.ct_field, field.fk_field))
        rows = _filled(self._rows(kind.model), type_field, key)
        left = rows.count() + self.links
        types = _target(type_field)._default_manager.using(rows.db)
        for one in types.filter(pk__in=rows.order_by().values(type_field.attname)).order_by("pk"):
            model = one.model_class()
            if not model or model._meta.concrete_model not in self.kinds:
                continue
            model = model._meta.concrete_model
            wanted: Any = F(key.name)
            there = self._rows(model).order_by().values("pk")
            if isinstance(key, TEXT):
                there = there.values(text=Cast("pk", models.TextField()))
                if _is_uuid(model) and not connections[rows.db].features.has_native_uuid_field:
                    wanted = Replace(wanted, Value("-"), Value(""))
            pairs = rows.annotate(wanted=wanted).filter(
                **{type_field.name: one.pk}, wanted__in=there).values_list("pk", key.name)
            to_key = model._meta.pk.to_python
            yield from self._link(kind, field, model, (
                (start, to_key(end)) for start, end in pairs.iterator(BATCH)))
        self.lost[label(field)] += left - self.links

    def _link(self, kind: Kind, field: Any, target: Model, pairs: Iterable[tuple]) -> Iterator[str]:
        predicate = self._term(kind.model, field)
        for start, end, *_ in pairs:
            if start is None or end is None:
                self.lost[label(field)] += 1
            else:
                self.links += 1
                yield f"{self._node(kind.model, start)} {predicate} {self._node(target, end)} .\n"

    # Names

    def _named(self, kind: Kind) -> Iterator[tuple[models.Model, str]]:
        """Each record with its name.

        A name may follow foreign keys. When one does so for the first time, reading goes on from
        that record with a join, instead of one more query for every record.
        """
        rows = self._rows(kind.model).annotate(
            **{_alias(field): _key(field) for field in kind.links})
        for model, other in self.kinds.items():
            if kind.model in other.broader:
                # It is written there, with everything that is known about it.
                rows = rows.filter(~Exists(self._rows(model).order_by().filter(pk=OuterRef("pk"))))
        joins: list[str] = []
        while True:
            batch = rows.defer(*self._unread(kind, joins))
            if joins:
                batch = batch.select_related(*joins)
            with closing(batch.iterator(BATCH)) as records:
                for record in records:
                    name = shows = ""
                    try:
                        name = self._name_of(record) if kind.has_str else ""
                    except Used as used:
                        if used.path and len(joins) < MOST_JOINS:
                            joins.append(used.path)
                            rows = rows.filter(pk__gte=record.pk)
                            break
                        shows = used.what
                    if kind.has_str and not name:
                        self.renamed[kind.model._meta.label, shows] += 1
                    yield record, name or self._plain_name(kind, record)
                else:
                    return

    def _name_of(self, record: models.Model) -> str:
        """`str(record)`, or nothing if that fails. Says what is missing if it takes a query."""
        try:
            with connections[record._state.db].execute_wrapper(_refuse):
                try:
                    return _short(str(record))
                except NeedsQuery:
                    self._stand_in(record)
                    str(record)
        except (Exception, NeedsQuery):
            pass
        return ""

    def _stand_in(self, record: models.Model, path: str = "") -> None:
        """Fills the gaps, so that they show when the name uses one."""
        kind = self.kinds[record._meta.concrete_model]
        for field in kind.unread:
            record.__dict__[field.attname] = StandIn(label(field))
        for field in record._meta.concrete_fields:
            if not field.is_relation or _is_only_a_key(field):
                continue
            here = path + field.name
            if field.is_cached(record):
                if (joined := field.get_cached_value(record)) is not None:
                    self._stand_in(joined, here + "__")
            elif record.__dict__[field.attname] is not None:
                field.set_cached_value(record, StandIn(path=here) if field in kind.links else StandIn(
                    label(field) if field in kind.unread else _target(field)._meta.label))

    @staticmethod
    def _plain_name(kind: Kind, record: models.Model) -> str:
        texts = (getattr(record, field.attname) or "" for field in kind.names)
        return next((_short(text) for text in texts if text.strip()),
                    f"{_words(kind.model._meta)} {record.pk}")

    def _unread(self, kind: Kind, joins: Iterable[str]) -> list[str]:
        """What was left out isn't even read, here or in a joined record."""
        found = [field.name for field in kind.unread]
        for path in joins:
            model = kind.model
            for name in path.split("__"):
                model = _target(model._meta.get_field(name))
            found += [f"{path}__{field.name}" for field in self.kinds[model].unread]
        return found


# These two are no Exceptions, so that no `__str__` can swallow them.


class NeedsQuery(BaseException):
    """A name asked the database."""


class Used(BaseException):
    """A name used something that isn't loaded: a foreign key to join, or `what` was left out."""

    def __init__(self, what: str, path: str) -> None:
        self.what, self.path = what, path


def _refuse(*_: object) -> None:
    raise NeedsQuery


class StandIn:
    """Takes the place of something that isn't loaded. Whoever uses it in any way hears so."""

    def __init__(self, what: str = "", path: str = "") -> None:
        object.__setattr__(self, "names", (what, path))

    def _use(self, *_: object) -> Any:
        raise Used(*object.__getattribute__(self, "names"))

    __getattribute__ = __getitem__ = __add__ = __radd__ = __eq__ = __hash__ = _use
    __str__ = __format__ = __bool__ = __len__ = __iter__ = _use


# Statements


def _state(node: str, said: Iterable[str]) -> str:
    return "".join(f"{node} {one} .\n" for one in said)


def _define(term: str, kind: str, name: str, about: str, *more: str) -> str:
    said = [f"{TYPE} <{OWL}{kind}>", f"{LABEL} {quoted(name)}"]
    return _state(term, [*said, *([f"{COMMENT} {quoted(about)}"] if about else []), *more])


def _words(thing: Any) -> str:
    return _sentence(str(thing.verbose_name))


def _sentence(words: str) -> str:
    """Django writes these in small letters. Names such as pH and mRNA stay as they are."""
    first = words.split(" ")[0]
    return words[:1].upper() + words[1:] if first.islower() else words


def _help(field: Any) -> str:
    """Django allows HTML in a help text."""
    return " ".join(strip_tags(str(field.help_text or field.db_comment or "")).split())


def _about(model: Model) -> str:
    """The first paragraph of the docstring. Django writes one itself where there is none."""
    text = inspect.cleandoc(model.__doc__ or "")
    if text.startswith(f"{model.__name__}("):
        text = model._meta.db_table_comment
    return " ".join(text.split("\n\n")[0].split())


def _short(name: str) -> str:
    name = " ".join(name.split())
    return name if len(name) <= LONGEST_NAME else name[:LONGEST_NAME - 1].rstrip() + "…"


# What a model or field is


def _ancestors(model: Model) -> Iterator[Model]:
    """The models with tables of their own that it inherits from, nearest first."""
    while _is_parent_link(model._meta.pk):
        model = _target(model._meta.pk)
        yield model


def _is_parent_link(field: Any) -> bool:
    return bool(field.is_relation and field.remote_field.parent_link and field.primary_key)


def _is_only_a_key(field: Any) -> bool:
    """A number that only the database uses. It is part of the address and says nothing else."""
    return field.primary_key and (_is_parent_link(field) or isinstance(field, models.AutoField)
                                  or field.has_default())


def _is_unique(field: Any) -> bool:
    return field.unique or any(rule.fields == (field.name,)
                               for rule in field.model._meta.total_unique_constraints)


def _target(field: Any) -> Model:
    return field.remote_field.model._meta.concrete_model


def _ends(field: Any) -> tuple[Any, Any]:
    """The two foreign keys in the table behind a many-to-many field."""
    through = field.remote_field.through._meta
    return (through.get_field(field.m2m_field_name()),
            through.get_field(field.m2m_reverse_field_name()))


def _is_uuid(model: Model) -> bool:
    return isinstance([model, *_ancestors(model)][-1]._meta.pk, models.UUIDField)


def _filled(rows: models.QuerySet, *fields: Any) -> models.QuerySet:
    return rows.filter(**{f"{field.name}__isnull": False for field in fields})


def _alias(field: Any) -> str:
    return f"procyon_{field.name}"


def _key(field: Any) -> Subquery:
    """The key that a foreign key leads to. Nothing if that model's manager hides the record."""
    return Subquery(_target(field)._default_manager.order_by().filter(
        **{field.target_field.name: OuterRef(field.attname)}).values("pk")[:1])
