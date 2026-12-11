#!/usr/bin/env bash
# Wipe the preview database and load one branch's migrations and demo data into it (fix list F-118).
# Run by the "Preview database" workflow (.github/workflows/preview-db.yml), never by hand against
# anything else.
#
#   PREVIEW_DATABASE_URL=... deploy/ci/preview-db.sh <checkout of the branch to load>
#
# 1. deploy/preview-db.mjs refuses any address that is not the preview project's session pooler.
# 2. The platform schemas (core, crm, wms and every wms_<hex> warehouse schema, pm, pulse, crew,
#    ledger, drizzle) and public are dropped. Supabase's own schemas (auth, storage and the rest)
#    stay as they are.
# 3. That branch's deploy/ci/db-setup.sh runs every migration in the documented order and loads
#    the same demo data as CI.
set -euo pipefail
: "${PREVIEW_DATABASE_URL:?PREVIEW_DATABASE_URL must be set}"
target="${1:?Give the checkout of the branch to load}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

node "$here/deploy/preview-db.mjs"

echo; echo "== wipe the platform schemas"
# One schema per transaction: dropping every schema in one transaction runs out of lock slots
# (max_locks_per_transaction) once the database is loaded. psql runs each \gexec statement on its
# own in autocommit mode. A run that stops part way leaves fewer schemas, and the next run drops
# the rest.
psql "$PREVIEW_DATABASE_URL" --no-psqlrc --quiet --set ON_ERROR_STOP=1 <<'SQL'
set client_min_messages = warning;
select format('drop schema %I cascade', nspname)
from pg_namespace
where nspname in ('core', 'crm', 'crew', 'drizzle', 'ledger', 'pm', 'pulse', 'wms')
   or nspname ~ '^wms_[0-9a-f]+$'
order by nspname
\gexec
-- Recreated without Supabase's default grants to anon and authenticated, on purpose: the apps
-- sign in as postgres, and the Data API must not read demo data with the publishable key.
-- Extensions the migrations need (pg_trgm) are created again by the migrations themselves.
begin;
drop schema if exists public cascade;
create schema public;
grant usage on schema public to anon, authenticated, service_role;
grant all on schema public to service_role;
commit;
SQL

echo; echo "== load the migrations and demo data"
cd "$target"
# The WMS seed runs through the app's stall guard (apps/wms/src/server/db/resilient-pool.ts), which
# gives up on a transaction after 2 minutes. Over the network one seed transaction takes longer, so
# the load raises the budgets to the job's own 3 hour limit.
DATABASE_URL="$PREVIEW_DATABASE_URL" DIRECT_URL="$PREVIEW_DATABASE_URL" \
  DATABASE_TX_STALL_MS=10800000 DATABASE_STALL_MS=10800000 \
  deploy/ci/db-setup.sh
echo; echo "The preview database now matches $(git rev-parse --short HEAD)."
