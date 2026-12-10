#!/bin/bash
# Tests restore.sh against scratch databases. Needs PG* env (PGHOST/PGUSER/PGPASSWORD) for a superuser and the
# postgresql client tools; run it where the server is reachable, e.g. inside the CI Postgres container:
#   docker exec -e PGUSER=quire <db container> bash /tmp/backup/restore.test.sh
# Never names a real database: the scratch name is restore_test_<pid> and every destructive step checks the prefix.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
db="restore_test_$$"
case "$db" in restore_test_*) ;; *) echo "restore.test: bad scratch name" >&2; exit 1 ;; esac
dump=$(mktemp)
sleeper=""
out=$(mktemp)

cleanup() {
  [ -n "$sleeper" ] && kill "$sleeper" 2>/dev/null || true
  psql -d postgres -qc "drop database if exists $db with (force)" >/dev/null 2>&1 || true
  rm -f "$dump" "$out"
}
trap cleanup EXIT

fail() { echo "restore.test: FAIL: $1" >&2; exit 1; }
sql() { psql -d "$db" -Atc "$1"; }
table_exists() { [ "$(sql "select count(*) from pg_tables where schemaname = 'public' and tablename = '$1'")" = 1 ]; }
restore() { PGDATABASE=$db bash "$here/restore.sh" "$@"; }

createdb --maintenance-db=postgres "$db"

# a. seed and dump
sql "create schema drizzle" >/dev/null
sql "create table drizzle.__drizzle_migrations(id serial primary key, hash text not null, created_at bigint)" >/dev/null
sql "insert into drizzle.__drizzle_migrations(hash, created_at) values ('m1', 1)" >/dev/null
sql "create table public.kept(id int)" >/dev/null
sql "insert into public.kept values (1), (2)" >/dev/null
pg_dump -Fc -d "$db" -f "$dump"

# b. a bad expand migration lands after the dump
sql "create table public.added(id int)" >/dev/null
sql "create type public.mood as enum ('a')" >/dev/null
sql "insert into drizzle.__drizzle_migrations(hash, created_at) values ('m2', 2)" >/dev/null

# c. default mode: warns, leaves the post-dump table, journal reset by the dump
restore "$dump" >"$out" 2>&1 || fail "default restore exited non-zero"
grep -q WARNING "$out" || fail "default restore printed no WARNING"
grep -q 'public.added' "$out" || fail "warning does not name public.added"
table_exists added || fail "default restore unexpectedly dropped public.added"
[ "$(sql 'select count(*) from drizzle.__drizzle_migrations')" = 1 ] || fail "journal count after default restore is not 1"

# d. --fresh without or with a wrong --confirm refuses and changes nothing
if restore --fresh "$dump" >/dev/null 2>&1; then fail "--fresh without --confirm succeeded"; fi
if restore --fresh --confirm nope "$dump" >/dev/null 2>&1; then fail "--fresh with a wrong --confirm succeeded"; fi
table_exists added || fail "refused --fresh still changed the database"

# e. another session blocks --fresh
psql -d "$db" -qc 'select pg_sleep(60)' >/dev/null 2>&1 &
sleeper=$!
for _ in $(seq 1 50); do
  [ "$(psql -d postgres -Atc "select count(*) from pg_stat_activity where datname = '$db' and state = 'active' and query like '%pg_sleep%'")" -ge 1 ] && break
  sleep 0.2
done
set +e
restore --fresh --confirm "$db" "$dump" >/dev/null 2>&1
status=$?
set -e
[ "$status" = 3 ] || fail "--fresh with a live session exited $status, expected 3"
table_exists added || fail "--fresh with a live session still changed the database"
kill "$sleeper" 2>/dev/null || true
wait "$sleeper" 2>/dev/null || true
sleeper=""
# The server backend outlives the killed client until pg_sleep returns: end it explicitly.
psql -d postgres -qc "select pg_terminate_backend(pid) from pg_stat_activity where datname = '$db' and pid <> pg_backend_pid()" >/dev/null
for _ in $(seq 1 50); do
  [ "$(psql -d postgres -Atc "select count(*) from pg_stat_activity where datname = '$db'")" = 0 ] && break
  sleep 0.2
done

# f. --fresh --confirm restores exactly the dump
restore --fresh --confirm "$db" "$dump" >"$out" 2>&1 || { cat "$out" >&2; fail "--fresh --confirm exited non-zero"; }
table_exists added && fail "public.added survived --fresh"
[ "$(sql "select count(*) from pg_type where typname = 'mood'")" = 0 ] || fail "type mood survived --fresh"
[ "$(sql 'select count(*) from public.kept')" = 2 ] || fail "public.kept lost rows"
[ "$(sql 'select count(*) from drizzle.__drizzle_migrations')" = 1 ] || fail "journal count after --fresh is not 1"

echo "restore.test: PASS"
