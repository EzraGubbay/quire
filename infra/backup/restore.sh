#!/bin/bash
# Restore the newest dump (or the one given) into the running db. Run inside the backup container:
#   docker compose exec backup restore.sh [dumpfile]
#   docker compose exec backup restore.sh --fresh --confirm <db> [dumpfile]
#
# Default mode: pg_restore --clean --if-exists. That only drops and recreates objects that are IN the dump, so tables
# created by a migration that ran after the dump survive; a leftover check warns about them (exit status unchanged).
# --fresh: drop and recreate the whole database, then restore. Destructive, so it needs --confirm equal to the
# database name, a readable dump, and no other connected sessions (stop the app first). Database-level settings
# (ALTER DATABASE ... SET) are not preserved; none are used. See infra/README.md.
# Never echo connection settings or turn on `set -x`: PG* variables may carry credentials.
set -euo pipefail

fresh=0
confirm=""
dump=""
while [ $# -gt 0 ]; do
  case "$1" in
    --fresh) fresh=1 ;;
    --confirm)
      [ $# -ge 2 ] || { echo "[restore] --confirm needs a database name" >&2; exit 2; }
      confirm=$2
      shift
      ;;
    -*) echo "[restore] unknown option: $1" >&2; exit 2 ;;
    *) dump=$1 ;;
  esac
  shift
done
dump=${dump:-$(ls -t /backups/db/quire-*.dump | head -1)}

if [ "$fresh" = 1 ]; then
  if [ "$confirm" != "$PGDATABASE" ]; then
    echo "[restore] refusing: --fresh needs --confirm $PGDATABASE (nothing changed)" >&2
    exit 2
  fi
  pg_restore --list "$dump" >/dev/null
  others=$(psql -d postgres -At -v db="$PGDATABASE" <<'SQL'
select count(*) from pg_stat_activity where datname = :'db' and pid <> pg_backend_pid();
SQL
  )
  if [ "$others" != "0" ]; then
    echo "[restore] refusing: $others other session(s) connected to $PGDATABASE; stop the app first (docker compose stop app)" >&2
    exit 3
  fi
  echo "[restore] fresh restore of $dump: dropping and recreating $PGDATABASE"
  dropdb --maintenance-db=postgres --if-exists "$PGDATABASE"
  createdb --maintenance-db=postgres "$PGDATABASE"
  pg_restore --no-owner --exit-on-error --dbname="$PGDATABASE" "$dump"
  rows=$(psql -d "$PGDATABASE" -Atc 'select count(*) from drizzle.__drizzle_migrations' 2>/dev/null || echo "n/a")
  echo "[restore] migration journal rows: $rows"
  echo "[restore] done"
  exit 0
fi

echo "[restore] restoring $dump into $PGDATABASE"
pg_restore --clean --if-exists --no-owner --dbname="$PGDATABASE" "$dump"
in_dump=$(pg_restore --list "$dump" | awk '$4=="TABLE" && $5!="DATA" {print $5"."$6}' | sort)
in_db=$(psql -d "$PGDATABASE" -Atc "select schemaname||'.'||tablename from pg_tables where schemaname in ('public','drizzle')" | sort)
leftover=$(comm -13 <(printf '%s\n' "$in_dump") <(printf '%s\n' "$in_db"))
if [ -n "$leftover" ]; then
  echo "[restore] WARNING: $(printf '%s\n' "$leftover" | wc -l | tr -d ' ') table(s) not in the dump remain: $(printf '%s\n' "$leftover" | paste -sd, -)" >&2
  echo "[restore] re-run with --fresh --confirm $PGDATABASE after stopping the app (see infra/README.md)" >&2
fi
echo "[restore] done"
