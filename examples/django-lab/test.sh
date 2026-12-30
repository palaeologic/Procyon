#!/bin/sh
# Tests the export and the example, on SQLite or on a throwaway PostgreSQL:
#
#   sh examples/django-lab/test.sh
#   sh packaging/ci/postgres.sh sh examples/django-lab/test.sh
#
# Needs the environment in examples/django-lab/.venv, which README.md there sets up.
set -eu
cd "$(dirname "$0")"
if [ -n "${PROCYON_TEST_DATABASE_URL:-}" ]; then
  # The server's certificate comes from an authority that was made for this one run.
  export LAB_DATABASE_URL="$PROCYON_TEST_DATABASE_URL?sslmode=verify-full&sslrootcert=$PROCYON_TEST_DATABASE_CA_FILE"
fi
python=$PWD/.venv/bin/python
"$python" manage.py test --no-input "$@"
cd ../../integrations/django
"$python" -m django test --settings tests.settings --no-input "$@"
