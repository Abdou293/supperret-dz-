#!/usr/bin/env bash
# Runs the SQL migrations + RLS tests against a THROW-AWAY local PostgreSQL (no cloud, no Docker).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
bin="$(ls -d /usr/lib/postgresql/*/bin | sort -V | tail -1)"
dir="$(mktemp -d)"; chmod 755 "$dir"
if [ "$(id -u)" = 0 ]; then
  chown postgres "$dir"; run() { su postgres -c "$*"; }
else run() { bash -c "$*"; }; fi
cleanup() { run "$bin/pg_ctl -D $dir/data -m immediate stop" >/dev/null 2>&1 || true; rm -rf "$dir"; }
trap cleanup EXIT
run "$bin/initdb -D $dir/data -A trust -U postgres" >/dev/null
run "$bin/pg_ctl -D $dir/data -o \"-p 54329 -k $dir -c listen_addresses=''\" -w start" >/dev/null
psqlc() { run "psql -h $dir -p 54329 -U postgres -v ON_ERROR_STOP=1 -q $*"; }
echo "create database t;" > "$dir/c.sql"; chmod 644 "$dir/c.sql"; psqlc -d postgres -f "$dir/c.sql" >/dev/null
psqlc -d t -f "$here/auth_stub.sql" >/dev/null
for f in "$here"/../migrations/*.sql; do psqlc -d t -f "$f" >/dev/null; done
out="$(psqlc -d t -f "$here/rls_admin.sql" 2>&1)" || { echo "$out" | tail -20; echo "RESULT: FAIL"; exit 1; }
echo "$out" | grep -c "NOTICE:  ok" | xargs echo "checks passed:"
echo "$out" | grep -q "ALL RLS CHECKS PASSED" && echo "RESULT: PASS" || { echo "RESULT: FAIL"; exit 1; }
