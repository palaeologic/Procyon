"""Writes the values of Django fields the way XSD and N-Triples want them."""

from collections.abc import Callable, Iterator
from datetime import datetime
from json import JSONEncoder
from typing import Any

from django.db import models
from django.utils import timezone

from .choice import is_private, snake

XSD = "http://www.w3.org/2001/XMLSchema#"

# In this order, because a DateTimeField is a DateField too.
DATATYPES: tuple[tuple[Any, str], ...] = (
    (models.BooleanField, "boolean"), (models.IntegerField, "integer"),
    (models.DecimalField, "decimal"), (models.FloatField, "double"),
    (models.DateTimeField, "dateTime"), (models.DateField, "date"), (models.TimeField, "time"),
    ((models.CharField, models.TextField, models.UUIDField, models.GenericIPAddressField,
      models.FileField, models.FilePathField, models.DurationField, models.JSONField), "string"))

# JSON escapes text the way N-Triples does. Not every database keeps the order of names in it.
quoted = JSONEncoder(ensure_ascii=False, sort_keys=True, default=str).encode


def datatype(field: Any) -> str | None:
    """Nothing for a kind of field that has no such form, such as binary data."""
    if _choices(field) or _is_range(_content(field)):
        return "string"
    return next((name for kind, name in DATATYPES if isinstance(_content(field), kind)), None)


def literals(field: Any) -> Callable[[Any], Iterator[str]]:
    """Turns a value of this field into literals: none for an empty one, several for a list."""
    form, kind = _form(field), datatype(field)
    ending = "" if kind == "string" else f"^^<{XSD}{kind}>"

    def write(value: Any) -> Iterator[str]:
        if isinstance(value, (list, tuple)):
            for entry in value:
                yield from write(entry)
        elif value is not None:
            try:
                text, end = form(value), ending
            except (AttributeError, TypeError, ValueError):
                # Packages have values of their own, such as an amount with its currency.
                text, end = str(value), ""
            if text.strip():
                yield quoted(text) + end

    return write


def _content(field: Any) -> Any:
    """What a list holds or what a generated field results in tells how to write it."""
    inner = None if _is_range(field) else getattr(field, "base_field", None)
    return inner if isinstance(inner, models.Field) else getattr(field, "output_field", field)


def _is_range(field: Any) -> bool:
    """Django's fields for PostgreSQL can't be imported everywhere, because they need its driver."""
    return hasattr(field, "range_type")


def _choices(field: Any) -> dict[Any, Any]:
    """What people see for each value. A list has them on the field for its entries."""
    return dict(field.flatchoices or _content(field).flatchoices)


def _form(field: Any) -> Callable[[Any], str]:
    content = _content(field)
    if shown := _choices(field):
        return lambda value: str(shown.get(value, value))
    if _is_range(content):
        return _range(_form(content.base_field))
    if isinstance(content, models.JSONField):
        return _json
    return {
        "boolean": lambda value: "true" if value else "false",
        "decimal": lambda value: format(value, "f"),
        "double": lambda value: repr(value).replace("inf", "INF").replace("nan", "NaN"),
        "dateTime": _moment,
        "date": lambda value: value.isoformat(),
        "time": lambda value: value.isoformat(),
    }.get(datatype(field) or "", str)


def _moment(value: datetime) -> str:
    """In the project's own time zone, because people will read it."""
    if timezone.is_naive(value):
        value = timezone.make_aware(value)
    return timezone.localtime(value).isoformat()


def _range(form: Callable[[Any], str]) -> Callable[[Any], str]:
    """The way PostgreSQL writes it. An end beside a square bracket belongs to the range."""

    def write(value: Any) -> str:
        if value.isempty:
            return ""
        lower, upper = ("" if end is None else form(end) for end in (value.lower, value.upper))
        return f"{'[' if value.lower_inc else '('}{lower}, {upper}{']' if value.upper_inc else ')'}"

    return write


def _json(value: Any) -> str:
    if isinstance(value, str):
        return value
    value = _public(value)
    return "" if value == {} else quoted(value)


def _public(value: Any) -> Any:
    """The names inside JSON are names as well, so the private ones stay out."""
    if isinstance(value, dict):
        return {name: _public(inner) for name, inner in value.items()
                if not is_private(snake(str(name)))}
    return [_public(inner) for inner in value] if isinstance(value, list) else value
