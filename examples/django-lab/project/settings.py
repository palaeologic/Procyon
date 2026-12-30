"""Settings for trying the example on your own computer. It has no sign-in, so keep it there."""

import os
from pathlib import Path
import sys
from urllib.parse import parse_qsl, unquote, urlsplit

from django.core.management.utils import get_random_secret_key

BASE_DIR = Path(__file__).resolve().parent.parent

# The export command lives elsewhere in this repository. In your own project, copy the folder
# procyon_django beside manage.py or install it with pip.
sys.path.append(str(BASE_DIR.parent.parent / "integrations" / "django"))

DEBUG = True
ALLOWED_HOSTS = ["127.0.0.1", "localhost"]
# Nobody signs in, so nothing that this key protects has to outlive a restart.
SECRET_KEY = get_random_secret_key()

INSTALLED_APPS = ["graphene_django", "procyon_django", "lab"]
MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
]
ROOT_URLCONF = "project.urls"
GRAPHENE = {"SCHEMA": "lab.schema.schema", "MIDDLEWARE": []}


def postgresql(address: str) -> dict[str, object]:
    """What Django wants to know, out of `postgres://user:password@host:5432/name?sslmode=…`."""
    parts = urlsplit(address)
    return {
        "ENGINE": "django.db.backends.postgresql",
        "NAME": unquote(parts.path[1:]),
        "USER": unquote(parts.username or ""),
        "PASSWORD": unquote(parts.password or ""),
        "HOST": parts.hostname or "",
        "PORT": parts.port or "",
        "OPTIONS": dict(parse_qsl(parts.query)),
    }


# The address holds a password, so it comes from the environment and is never written down here.
DATABASE_URL = os.environ.get("LAB_DATABASE_URL")
DATABASES = {
    "default": postgresql(DATABASE_URL) if DATABASE_URL else {
        "ENGINE": "django.db.backends.sqlite3", "NAME": BASE_DIR / "lab.sqlite3"},
}
DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"
TIME_ZONE = "Europe/Amsterdam"
