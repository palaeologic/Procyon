"""python manage.py procyon_export lab > lab.nt"""

from argparse import ArgumentParser
from collections.abc import Callable, Iterator
from contextlib import ExitStack, contextmanager
from datetime import datetime
import os
from pathlib import Path
import re
from shlex import quote
from traceback import clear_frames
from typing import Any

from django.core.management.base import BaseCommand, CommandError
from django.db import connections, transaction

from procyon_django.choice import Choice, Unknown
from procyon_django.export import Export

BASE = re.compile(r"https?://[^\s<>\"{}|\\^`?#]+/")
USELESS = "The export isn't complete, so don't use it."


class Command(BaseCommand):
    help = "Writes your models and their records as one file that Procyon opens as a graph."

    def add_arguments(self, parser: ArgumentParser) -> None:
        parser.add_argument(
            "names", nargs="+", metavar="NAME",
            help="app or model to export, such as lab or lab.Antibody. A field whose name says "
                 "that it may be private stays out until you name it too, such as "
                 "lab.Supplier.contact_email")
        parser.add_argument("--exclude", nargs="+", default=[], metavar="NAME",
                            help="app, model or field to leave out")
        parser.add_argument("--base", metavar="ADDRESS",
                            help="what the address of each record starts with, such as "
                                 "https://lab.example.org/. Don't change it afterwards")
        parser.add_argument("--title", metavar="TEXT", help="what Procyon calls the data")
        parser.add_argument("--output", type=Path, metavar="FILE",
                            help="write to this file, once everything has been read")

    def handle(self, names: list[str], exclude: list[str], base: str | None, title: str | None,
               output: Path | None, **options: Any) -> None:
        project = os.environ.get("DJANGO_SETTINGS_MODULE", "django").split(".")[0]
        base = base or f"https://example.org/{project}/"
        if not BASE.fullmatch(base):
            raise CommandError("--base must be a web address that ends with a slash")
        try:
            choice = Choice(names, exclude)
        except Unknown as error:
            raise CommandError(f"{error}.") from None
        apps = dict.fromkeys(model._meta.app_config.verbose_name for model in choice.models)
        export = Export(choice, base)
        version = datetime.now().strftime("%Y-%m-%d.%H%M")
        databases = {model._default_manager.db for model in choice.models}
        try:
            with snapshots(databases), self._open(output) as write:
                for lines in export.definitions(title or ", ".join(map(str, apps)), version):
                    write(lines)
                for kind in export.kinds.values():
                    self._write(export, kind, write)
        except OSError as error:
            raise CommandError(f"Writing failed: {error.strerror}. {USELESS}") from None
        self._report(choice, export)
        if output:
            self._say("Written. To look at it, type this in the folder of Procyon:\n"
                      f"  bun run open {quote(str(output.resolve()))}")

    def _write(self, export: Export, kind: Any, write: Callable[[str], object]) -> None:
        name = kind.model._meta.label
        try:
            for lines in export.records(kind):
                write(lines)
        except OSError:
            raise
        except Exception as error:
            # The traceback holds an open cursor. Left to the garbage collector, that one could
            # close in the middle of another query, and psycopg would wait for itself.
            clear_frames(error.__traceback__)
            raise CommandError(
                f"{name} can't be read ({type(error).__name__}). {USELESS} Are all migrations "
                "applied? With --traceback you see the details, which may quote your data."
            ) from error
        self._say(f"{export.counts[name]:>9,} {name}")

    @contextmanager
    def _open(self, output: Path | None) -> Iterator[Callable[[str], object]]:
        if not output:
            if hasattr(self.stdout, "reconfigure"):
                self.stdout.reconfigure(encoding="utf-8", errors="replace", newline="\n")
            yield self.stdout.write
            return
        # An unfinished file could pass for a whole one, so it gets its name at the end.
        part = output.with_name(output.name + ".part")
        try:
            with part.open("w", encoding="utf-8", errors="replace", newline="\n") as file:
                yield file.write
            part.replace(output)
        finally:
            part.unlink(missing_ok=True)

    def _report(self, choice: Choice, export: Export) -> None:
        self._say(f"{sum(export.counts.values()):>9,} records in all, with {export.links:,} links")
        left = {f"Left out, because {why}": [*what] for why, what in choice.left_out.items()}
        left["Left out, because the record at the other end is missing or hidden"] = [
            f"{count:,} links of {field}" for field, count in export.lost.items() if count]
        left["Given a plain name such as \u201cSample 42\u201d, because str() would show what was left "
             "out"] = [f"{count:,} of {model} ({shows})"
                       for (model, shows), count in export.renamed.items() if shows]
        left["Given a plain name, because str() fails or asks the database"] = [
            f"{count:,} of {model}" for (model, shows), count in export.renamed.items() if not shows]
        for reason, things in left.items():
            if things:
                self._say("\n  ".join([f"{reason}:", *things]))

    def _say(self, text: str) -> None:
        # Django colours this stream red, but none of this is an error.
        self.stderr.write(text, str)


@contextmanager
def snapshots(databases: set[str]) -> Iterator[None]:
    """One consistent picture of the data. PostgreSQL also refuses to change anything then."""
    with ExitStack() as stack:
        for name in sorted(databases):
            connection = connections[name]
            # Inside a transaction that others began, such as a test's, theirs decides.
            begins = not connection.in_atomic_block
            stack.enter_context(transaction.atomic(using=name))
            if begins and connection.vendor == "postgresql":
                with connection.cursor() as cursor:
                    cursor.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        yield
