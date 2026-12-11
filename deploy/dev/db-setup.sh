#!/usr/bin/env bash
# Build the whole local database: start Postgres, run every migration in the right
# order, then load the demo data. Safe to run again.
#
#   deploy/dev/db-setup.sh              migrate, and seed only if the demo data is missing
#   deploy/dev/db-setup.sh --migrate    migrate only (use this after you add a migration)
#   deploy/dev/db-setup.sh --reseed     migrate, then reload all demo data
#
# Migration order is the one in docs/DEPLOYMENT.md: CRM, WMS, core, Projects, Pulse, then Crew and Ledger.
# Reseeding wipes and rebuilds the demo orgs only (kitstak and northwind-robotics, plus Crew's crew-only).
# Orgs you created by signing up stay.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

MODE="${1:-auto}"
"$DEV_DIR/db-start.sh"

export NODE_ENV=development
export DATABASE_URL="$DEV_DATABASE_URL" DIRECT_URL="$DEV_DATABASE_URL"
# The seeds read the shared sign-in secret; take it from the generated env files.
"$DEV_DIR/env-init.sh" >/dev/null
export BETTER_AUTH_SECRET="$(cat "$RUN_DIR/auth-secret")"

cd "$REPO_ROOT"
step() { echo; echo "== $*"; }

step "migrate crm";      pnpm --silent --filter kitstak-crm db:migrate
step "migrate wms";      pnpm --silent --filter kitstak-wms db:migrate
step "migrate core";     pnpm --silent --filter @kitstak/db db:migrate
step "migrate projects"; pnpm --silent --filter kitstak-projects db:migrate
step "migrate pulse";    pnpm --silent --filter kitstak-pulse db:migrate
step "migrate crew";     pnpm --silent --filter kitstak-crew db:migrate
step "migrate ledger";   pnpm --silent --filter kitstak-ledger db:migrate

[ "$MODE" = "--migrate" ] && { echo; echo "Migrations done."; exit 0; }

seeded="$(dev_sql "SELECT count(*) FROM core.organization WHERE slug IN ('kitstak', 'northwind-robotics')")"
# Crew and Ledger joined the demo data later, so a database seeded before them has the orgs but not their rows.
crew_ledger="$(dev_sql "SELECT (EXISTS (SELECT 1 FROM crew.people p JOIN core.organization o ON o.id = p.org_id WHERE o.slug = 'northwind-robotics')
  AND EXISTS (SELECT 1 FROM ledger.settings s JOIN core.organization o ON o.id = s.org_id WHERE o.slug = 'kitstak'))::int")"
if [ "$MODE" != "--reseed" ] && [ "$seeded" = "2" ] && [ "$crew_ledger" = "1" ]; then
  echo; echo "Demo data is already there (use --reseed to reload it)."
  exit 0
fi

if [ "$MODE" = "--reseed" ] || [ "$seeded" != "2" ]; then
  step "seed crm (org northwind-robotics)"; pnpm --silent --filter kitstak-crm db:seed
  step "seed wms (org kitstak)";            pnpm --silent --filter kitstak-wms db:seed | tail -n 3
  step "seed wms fixtures";                 pnpm --silent --filter kitstak-wms db:fixtures | head -n 1
  step "seed projects (both orgs)";         pnpm --silent --filter kitstak-projects db:seed | tail -n 2
  step "seed pulse (both orgs)";            pnpm --silent --filter kitstak-pulse db:seed | grep '^db:seed'
else
  echo; echo "Demo orgs are there; adding the Crew and Ledger demo data they are missing."
fi
# Crew last but one: its final phase syncs into the sibling apps seeded above.
step "seed crew (all orgs)";              pnpm --silent --filter kitstak-crew db:seed --org=all | tail -n 3
step "seed ledger (org kitstak)";         pnpm --silent --filter kitstak-ledger db:seed | tail -n 3
echo; echo "Database is ready: $DEV_DATABASE_URL"
