#!/usr/bin/env bash
# Build the test database in CI (fix list F-32): run every migration in the order from
# docs/DEPLOYMENT.md (CRM, WMS, core, Projects, Pulse, then Crew and Ledger), then load the demo data the DB tests read.
# Needs DATABASE_URL pointing at an empty, reachable Postgres. Mirrors deploy/dev/db-setup.sh.
set -euo pipefail
: "${DATABASE_URL:?DATABASE_URL must point at the CI database}"
export DIRECT_URL="${DIRECT_URL:-$DATABASE_URL}"
export NODE_ENV="${NODE_ENV:-development}"
# The seeds run outside Next and write to every app, so they open every module the way the dev
# servers do (.env.local). The plan gate opens only on this flag (fix list F-108).
export ENTITLEMENTS_DEV_ALLOW_ALL="${ENTITLEMENTS_DEV_ALLOW_ALL:-1}"
# Test-only values. Not secrets: CI has no real sign-in.
export BETTER_AUTH_SECRET="${BETTER_AUTH_SECRET:-ci-only-auth-secret-not-used-anywhere-real}"
export BETTER_AUTH_URL="${BETTER_AUTH_URL:-http://localhost:3000}"

cd "$(dirname "${BASH_SOURCE[0]}")/../.."
step() { echo; echo "== $*"; }

step "migrate crm";      pnpm --silent --filter kitstak-crm db:migrate
step "migrate wms";      pnpm --silent --filter kitstak-wms db:migrate
step "migrate core";     pnpm --silent --filter @kitstak/db db:migrate
step "migrate projects"; pnpm --silent --filter kitstak-projects db:migrate
step "migrate pulse";    pnpm --silent --filter kitstak-pulse db:migrate
step "migrate crew";     pnpm --silent --filter kitstak-crew db:migrate
step "migrate ledger";   pnpm --silent --filter kitstak-ledger db:migrate

# A suite that brings its own rows (tools/kitstak-mcp) needs only the tables.
if [ "${CI_DB_SEED:-1}" = "0" ]; then echo; echo "CI database is migrated, with no demo data."; exit 0; fi

step "seed crm";          pnpm --silent --filter kitstak-crm db:seed
step "seed wms";          pnpm --silent --filter kitstak-wms db:seed
step "seed wms fixtures"; pnpm --silent --filter kitstak-wms db:fixtures
step "seed projects";     pnpm --silent --filter kitstak-projects db:seed
step "seed pulse";        pnpm --silent --filter kitstak-pulse db:seed
echo; echo "CI database is ready."
