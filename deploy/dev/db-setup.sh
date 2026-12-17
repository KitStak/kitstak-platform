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
# The seeds run outside Next and write to every app, so they open every module the way the dev
# servers do (.env.local). The plan gate opens only on this flag (fix list F-108).
export ENTITLEMENTS_DEV_ALLOW_ALL="${ENTITLEMENTS_DEV_ALLOW_ALL:-1}"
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
# The seeds mark the database only once every one of them has finished, so a run that failed
# partway (a Ledger seed check, say) seeds again next time. A database seeded before the mark
# existed has the orgs but no mark: it gets the Crew and Ledger seeds, which it may be missing.
done_mark="$(dev_sql "SELECT coalesce(current_setting('kitstak.dev_seeded', true), '')")"
if [ "$MODE" != "--reseed" ] && [ "$seeded" = "2" ] && [ "$done_mark" = "1" ]; then
  echo; echo "Demo data is already there (use --reseed to reload it)."
  exit 0
fi

dev_sql "ALTER DATABASE $PG_DATABASE RESET kitstak.dev_seeded" >/dev/null
if [ "$MODE" = "--reseed" ] || [ "$seeded" != "2" ]; then
  step "seed crm (org northwind-robotics)"; pnpm --silent --filter kitstak-crm db:seed
  step "seed wms (org kitstak)";            pnpm --silent --filter kitstak-wms db:seed | tail -n 3
  step "seed wms fixtures";                 pnpm --silent --filter kitstak-wms db:fixtures | sed -n '1p'
  step "seed projects (both orgs)";         pnpm --silent --filter kitstak-projects db:seed | tail -n 2
  step "seed pulse (both orgs)";            pnpm --silent --filter kitstak-pulse db:seed | grep '^db:seed'
else
  echo; echo "Demo orgs are there; seeding Crew and Ledger again, since the last seed did not finish."
fi
# Crew last but one: its final phase syncs into the sibling apps seeded above.
step "seed crew (all orgs)";              pnpm --silent --filter kitstak-crew db:seed --org=all | tail -n 3
step "seed ledger (org kitstak)";         pnpm --silent --filter kitstak-ledger db:seed | tail -n 3
dev_sql "ALTER DATABASE $PG_DATABASE SET kitstak.dev_seeded = '1'" >/dev/null
echo; echo "Database is ready: $DEV_DATABASE_URL"
