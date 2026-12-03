#!/bin/sh
# Base PostgreSQL jetable + application en mode production (pour les tests)
set -e
PG=${PGBIN:-/usr/lib/postgresql/16/bin}
DIR=/tmp/cjle-pg
AS=""; [ "$(id -u)" = "0" ] && AS="su postgres -c"
run() { if [ -n "$AS" ]; then su postgres -c "$*"; else sh -c "$*"; fi; }
if ! run "$PG/pg_ctl -D $DIR status" >/dev/null 2>&1; then
  rm -rf $DIR; run "$PG/initdb -D $DIR -A trust -U postgres" >/dev/null
  run "$PG/pg_ctl -D $DIR -o '-p 5499 -k /tmp -c max_connections=200' -l /tmp/cjle-pg.log start" >/dev/null
fi
Q="psql -q -h 127.0.0.1 -p 5499 -U postgres -v ON_ERROR_STOP=1"
$Q -d postgres -c "drop database if exists cjle with (force)" -c "create database cjle"
$Q -d postgres -c "do \$\$ begin if not exists (select 1 from pg_roles where rolname='anon') then create role anon login; create role authenticated; end if; end \$\$"
$Q -d cjle -f supabase/installation.sql
echo "Base prête"
