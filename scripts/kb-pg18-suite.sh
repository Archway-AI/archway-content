#!/usr/bin/env bash
# Runs the archway.kb.v1 PostgreSQL 18 conformance and benchmark suite against
# an ephemeral cluster. The cluster listens only on a unix socket in a fresh
# mktemp directory, named by a free port the kernel picks, and is stopped and
# deleted on any exit, so concurrent runs never share a socket or data dir.
# /tmp may be a small shared tmpfs, so WAL is kept tiny: 1 MB segments,
# minimal WAL, frequent checkpoints. Durability settings are off because the
# cluster is thrown away; the benchmark only times reads.
set -euo pipefail

PGBIN=${PGBIN:-/usr/lib/postgresql/18/bin}
REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)

stop_cluster() {
  if [[ -d "$ROOT/data" ]]; then
    echo "pg18 cluster footprint before teardown: $(du -sh "$ROOT" | cut -f1)" >&2
  fi
  if [[ -f "$ROOT/data/postmaster.pid" ]]; then
    "$PGBIN/pg_ctl" -D "$ROOT/data" -m fast -w stop >/dev/null 2>&1 || true
  fi
  rm -rf "$ROOT"
}
# The trap goes in right after mktemp so a failure on any later line still
# deletes the directory.
ROOT=$(mktemp -d "${TMPDIR:-/tmp}/pg18-kb.XXXXXX")
trap stop_cluster EXIT INT TERM
PORT=$(node -e "const s = require('node:net').createServer().listen(0, '127.0.0.1', () => { console.log(s.address().port); s.close() })")

chmod 700 "$ROOT"
"$PGBIN/initdb" -D "$ROOT/data" -U postgres -A trust --no-sync --wal-segsize=1 -E UTF8 --locale=C.UTF-8 >"$ROOT/initdb.log"
"$PGBIN/pg_ctl" -D "$ROOT/data" -l "$ROOT/server.log" -w \
  -o "-p $PORT -k $ROOT -c listen_addresses='' -c max_connections=40 \
     -c fsync=off -c full_page_writes=off -c wal_level=minimal -c max_wal_senders=0 \
     -c max_wal_size=32MB -c min_wal_size=4MB" start >/dev/null
"$PGBIN/psql" -X -q -h "$ROOT" -p "$PORT" -U postgres -d postgres -Atc 'SELECT version()'

export KB_PGHOST=$ROOT KB_PGPORT=$PORT KB_PGBIN=$PGBIN
cd "$REPO"
node --test --test-concurrency=1 "$@" ${KB_PG_TESTS:-tests/kb-pg/*.test.ts}
