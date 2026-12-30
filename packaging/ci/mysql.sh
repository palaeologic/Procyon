#!/bin/sh
# Runs a command against the MySQL that GitHub's Linux machines come with. Only for those: this
# neither installs nor downloads anything, because MySQL is under the GPL. Nobody has run it yet.
#
#   sh packaging/ci/mysql.sh bun test tests/live.test.ts sources/sql
#
# The command gets PROCYON_TEST_MYSQL_URL, for an account that may create databases and users.
set -eu
[ $# -gt 0 ] || { echo "Usage: sh packaging/ci/mysql.sh COMMAND..." >&2; exit 2; }
[ -n "${GITHUB_ACTIONS:-}" ] || { echo "This starts the MySQL of a GitHub machine, and nothing here." >&2; exit 2; }

sudo systemctl start mysql.service
# GitHub documents this account. It is the same on all of its machines, and gone with each of them.
account=root
export PROCYON_TEST_MYSQL_URL="mysql://$account:$account@127.0.0.1:3306/mysql"
exec "$@"
