"""Decides what may leave the project: the models that someone named, without anything private."""

from collections import defaultdict
from collections.abc import Collection, Iterable
import re
from typing import Any

from django.apps import apps
from django.core.exceptions import FieldDoesNotExist
from django.db import models

Model = type[models.Model]

# What a name says when its content isn't for everyone. It looks at whole words, because
# "secretion" is no secret.
PRIVATE = re.compile(
    r"passw(or)?d|passphrase|credential|e_?mail|(^|_)(pwd|session)|(^|_)secrets?(_|$)"
    r"|token(s|_|$)"
    r"|(access|api|auth|encryption|licen[cs]e|private|secret|signing|ssh)_?keys?(_|$)")
BY_NAME = "their names say that they may be private. To export one, name it as well"


class Unknown(Exception):
    """An argument that doesn't fit this project. It names code and never data."""


class Choice:
    """`models` to export, the `hidden` fields, and what was `left_out` for which reason."""

    def __init__(self, names: Iterable[str], exclude: Iterable[str] = ()) -> None:
        self.models: dict[Model, None] = {}
        self.hidden: set[Any] = set()
        self.left_out: dict[str, dict[str, None]] = defaultdict(dict)
        named: set[Any] = set()
        for name in names:
            found, field = _find(name)
            if field:
                named.add(field)
                continue
            self.models |= dict.fromkeys(found)
            if "." in name:
                named.update(found)
        if field := next((one for one in named if not isinstance(one, type)
                          and one.model not in self.models), None):
            raise Unknown(f"{label(field)} is a field. Name its model or app too")
        for name in exclude:
            found, field = _find(name)
            if not field:
                self._hide(found)
            elif getattr(field, "primary_key", False):
                raise Unknown(f"{name} is part of every address. Exclude its model instead")
            else:
                self.hidden.add(field)
        for model in [*self.models]:
            self._keep_private(model, named)
        if not self.models:
            private = f", because {BY_NAME}: {', '.join(self.left_out[BY_NAME])}"
            raise Unknown(f"Nothing is left to export{private if self.left_out[BY_NAME] else ''}")

    def leave_out(self, reason: str, what: str) -> None:
        self.left_out[reason][what] = None

    def _hide(self, found: Iterable[Model]) -> None:
        for model in found:
            self.models.pop(model, None)
            self.hidden.update((*model._meta.local_fields, *model._meta.local_many_to_many))

    def _keep_private(self, model: Model, named: Collection[Any]) -> None:
        key, name = model._meta.pk, model._meta.label
        if key not in named and _is_private_field(key):
            # It would be in the address of every record.
            name = f"{label(key)}, and with this key all of {name}"
        elif model in named or not is_private(snake(model.__name__)):
            name = ""
        if name:
            self._hide([model])
            self.leave_out(BY_NAME, name)
            return
        for field in (*model._meta.fields, *model._meta.many_to_many):
            if _is_private_field(field) and field not in named and field not in self.hidden:
                self.hidden.add(field)
                kind = f" ({type(field).__name__})" if not is_private(field.name) else ""
                self.leave_out(BY_NAME, label(field) + kind)


def is_private(name: str) -> bool:
    return bool(PRIVATE.search(name.lower()))


def _is_private_field(field: Any) -> bool:
    """Nobody keeps a column encrypted that everyone may read."""
    return (is_private(field.name) or isinstance(field, models.EmailField)
            or "encrypted" in type(field).__name__.lower())


def snake(name: str) -> str:
    """The name of a model or one inside JSON, written like that of a field."""
    return re.sub(r"(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])|\W+", "_", name).lower()


def label(field: Any) -> str:
    return f"{field.model._meta.label}.{field.name}"


def _find(name: str) -> tuple[list[Model], Any]:
    """What `lab`, `lab.Antibody` or `lab.Antibody.clone` stands for: models, or one field."""
    app, *rest = name.split(".", 2)
    try:
        if not rest:
            return [model for model in apps.get_app_config(app).get_models()
                    if not model._meta.proxy], None
        model = apps.get_model(app, rest[0])
        field = model._meta.get_field(rest[1]) if rest[1:] else None
    except (LookupError, FieldDoesNotExist):
        raise Unknown(f"This project has no {name}") from None
    if isinstance(field, models.ForeignObjectRel):
        raise Unknown(f"{name} is the other end of {label(field.field)}. Name that field instead")
    if model._meta.proxy:
        raise Unknown(f"{name} is a proxy. Name the model behind it instead: "
                      f"{model._meta.concrete_model._meta.label}")
    return [model], field
