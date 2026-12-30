from io import StringIO
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from unittest import skipUnless

from django.conf import settings
from django.core.management import call_command
from django.test import TestCase

from lab.example import load
from lab.models import Sample

PROCYON = settings.BASE_DIR.parent.parent
PYTHON = PROCYON / ".venv" / "bin" / "python"


@skipUnless(PYTHON.exists(), "needs the environment of Procyon itself")
class Rules(TestCase):
    """The whole way, from the database through the export and the rule to a checked release."""

    def test_a_sample_belongs_to_every_broader_type(self) -> None:
        load()
        broader = 0
        for sample in Sample.objects.all():
            cell_type = sample.cell_type
            while cell_type := cell_type.parent:
                broader += 1
        with TemporaryDirectory() as folder:
            file = Path(folder, "lab.nt")
            call_command("procyon_export", "lab", output=file, stderr=StringIO())
            result = subprocess.run(
                [PYTHON, "-m", "release", "draft", file, settings.BASE_DIR / "lab.rules",
                 "--into", Path(folder, "sources"), "--to", Path(folder, "releases")],
                cwd=PROCYON, capture_output=True, text=True)
        self.assertEqual(result.stderr, "")
        self.assertRegex(result.stdout, rf"Ready: 269 records with .* and {broader} calculated")
