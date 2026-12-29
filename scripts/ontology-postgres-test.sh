#!/usr/bin/env bash
set -euo pipefail
# Never reuse a developer or runner database. Only this user can enter the socket directory.
bin=${PG_BINDIR:-"$(pg_config --bindir)"}
export KTEAM_TEST_PG_BINDIR="$bin"
root=$(mktemp -d /tmp/kteam-ontology-XXXXXXXX)
export PGHOST="$root" PGPORT=5432 PGUSER=postgres PGDATABASE=postgres KTEAM_TEST_PG_SOCKET="$root"
cleanup() {
  if [[ -f "$root/data/postmaster.pid" ]]; then
    "$bin/pg_ctl" -D "$root/data" -m fast -w stop || return 1
  fi
  rm -r "$root"
}
trap cleanup EXIT
"$bin/initdb" --no-sync --no-locale --encoding=UTF8 --auth-local=trust --auth-host=reject -U postgres -D "$root/data"
"$bin/pg_ctl" -D "$root/data" -l "$root/server.log" -o "-k $root -h ''" -w start
node --test dist/tests/ontology-postgres.test.js dist/tests/ontology-compiler.test.js dist/tests/ontology-storage-contract.test.js
