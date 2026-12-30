from io import StringIO
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from unittest import skipUnless

from django.conf import settings
from django.core.management import call_command
from django.test import TestCase

from lab.example import load
from lab.models import Marker, Sample

PROCYON = settings.BASE_DIR.parent.parent
PYTHON = PROCYON / ".venv" / "bin" / "python"


@skipUnless(PYTHON.exists(), "needs the environment of Procyon itself")
class Rules(TestCase):
    """The whole way, from the database through the export and the rules to a checked release."""

    def release(self, folder: str, *files: str) -> str:
        """Returns what the command says."""
        file = Path(folder, "lab.nt")
        call_command("procyon_export", "lab", output=file, stderr=StringIO())
        result = subprocess.run(
            [PYTHON, "-m", "release", "draft", file, *(settings.BASE_DIR / one for one in files),
             "--into", Path(folder, "sources"), "--to", Path(folder, "releases")],
            cwd=PROCYON, capture_output=True, text=True)
        self.assertEqual(result.stderr, "")
        return result.stdout

    def test_a_sample_belongs_to_every_broader_type(self) -> None:
        load()
        broader = 0
        for sample in Sample.objects.all():
            cell_type = sample.cell_type
            while cell_type := cell_type.parent:
                broader += 1
        with TemporaryDirectory() as folder:
            said = self.release(folder, "lab.rules")
        self.assertRegex(said, rf"Ready: 269 records with .* and {broader} calculated")

    def test_an_ontology_adds_what_it_knows_about_the_markers(self) -> None:
        load()
        with TemporaryDirectory() as folder:
            self.release(folder, "../immunology.ttl", "immunology.rules")
            facts = "".join(file.read_text("utf-8") for file in Path(folder, "releases/rdf").iterdir())
        ontology, marker = "https://example.org/immunology#", Marker.objects.get(name="CD3")
        self.assertIn(f"<{ontology}NaiveCD4TCell> <{ontology}expresses> "
                      f"<https://example.org/project/id/Marker-{marker.pk}> ", facts)
