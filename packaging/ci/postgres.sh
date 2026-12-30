#!/bin/sh
# Runs a command against a throwaway PostgreSQL that accepts only TLS connections, with a
# certificate from an authority made for this one run. Needs PostgreSQL's programs and
# openssl, not root. Everything it makes is in one temporary folder, which it deletes.
#
#   sh packaging/ci/postgres.sh bun test tests/views.test.ts
#
# The command gets PROCYON_TEST_DATABASE_URL and PROCYON_TEST_DATABASE_CA_FILE.
# PG_BIN names the folder with initdb and pg_ctl, PG_PORT the port (55432).
set -eu
[ $# -gt 0 ] || { echo "Usage: sh packaging/ci/postgres.sh COMMAND..." >&2; exit 2; }

port=${PG_PORT:-55432}
views=$(cd "$(dirname "$0")/../.." && pwd)/server/views.sql
if [ -z "${PG_BIN:-}" ]; then
  # Debian and Ubuntu keep the programs out of PATH, one folder per version.
  PG_BIN=$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -n 1)
  [ -n "$PG_BIN" ] || PG_BIN=$(dirname "$(command -v pg_ctl)")
fi

work=$(mktemp -d)
stop() {
  if [ -f "$work/data/postmaster.pid" ]; then "$PG_BIN/pg_ctl" --pgdata "$work/data" --mode immediate --silent stop || true; fi
  rm -rf "$work"
}
trap stop EXIT
trap 'exit 130' INT TERM
umask 077

# The authority, then the server's certificate for "localhost". Both expire tomorrow.
openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 1 -subj "/CN=Procyon test authority" \
  -keyout "$work/ca.key" -out "$work/ca.pem" 2>/dev/null
openssl req -newkey rsa:2048 -nodes -sha256 -subj "/CN=localhost" \
  -keyout "$work/server.key" -out "$work/server.csr" 2>/dev/null
echo "subjectAltName=DNS:localhost" > "$work/server.ext"
openssl x509 -req -sha256 -days 1 -in "$work/server.csr" -extfile "$work/server.ext" \
  -CA "$work/ca.pem" -CAkey "$work/ca.key" -CAcreateserial -out "$work/server.pem" 2>/dev/null

"$PG_BIN/initdb" --pgdata "$work/data" --username administrator --auth trust --encoding UTF8 --no-locale --no-sync >/dev/null
cat >> "$work/data/postgresql.conf" <<CONF
listen_addresses = 'localhost'
port = $port
unix_socket_directories = '$work'
ssl = on
ssl_cert_file = '$work/server.pem'
ssl_key_file = '$work/server.key'
password_encryption = 'scram-sha-256'
CONF
# The administrator uses the socket in the private folder. The network needs TLS and a password.
cat > "$work/data/pg_hba.conf" <<CONF
local   all all               trust
hostssl all all 127.0.0.1/32  scram-sha-256
hostssl all all ::1/128       scram-sha-256
CONF
"$PG_BIN/pg_ctl" --pgdata "$work/data" --log "$work/log" --wait --silent start || { cat "$work/log" >&2; exit 1; }

password=$(openssl rand -hex 24)
admin() { "$PG_BIN/psql" --host "$work" --port "$port" --username administrator --no-psqlrc --quiet --set ON_ERROR_STOP=1 "$@"; }
admin --dbname postgres --command "CREATE DATABASE procyon_test"
admin --dbname procyon_test --file "$views"
# The same rights as docs/deploy.md gives the server in a real deployment.
admin --dbname procyon_test <<SQL
CREATE ROLE procyon LOGIN PASSWORD '$password';
GRANT SELECT, INSERT, DELETE ON procyon_views TO procyon;
-- Django's tests make a database of their own. In this one the role may do no more than before.
ALTER ROLE procyon CREATEDB;
SQL

export PROCYON_TEST_DATABASE_URL="postgres://procyon:$password@localhost:$port/procyon_test"
export PROCYON_TEST_DATABASE_CA_FILE="$work/ca.pem"
# On a Mac, Django's driver finds PostgreSQL's library through pg_config.
export PATH="$PATH:$PG_BIN"
status=0
"$@" || status=$?
exit "$status"
