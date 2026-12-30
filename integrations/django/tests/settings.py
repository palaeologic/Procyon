"""The example's settings, with models that are hard to export instead of the example's own.

From integrations/django, with the environment of the example:

    ../../examples/django-lab/.venv/bin/python -m django test --settings tests.settings
"""

from pathlib import Path
import sys

sys.path.append(str(Path(__file__).resolve().parents[3] / "examples" / "django-lab"))

from project.settings import *  # noqa: E402, F403

INSTALLED_APPS = [
    "django.contrib.contenttypes", "django.contrib.auth", "procyon_django", "tests"]
if DATABASE_URL:  # noqa: F405
    INSTALLED_APPS.append("django.contrib.postgres")
# Make every table straight from its model, all at once.
MIGRATION_MODULES = {"contenttypes": None, "auth": None, "tests": None}
MIDDLEWARE = []
ROOT_URLCONF = None
USE_TZ = True  # The default since Django 5.0. The export works with 4.2 too.
