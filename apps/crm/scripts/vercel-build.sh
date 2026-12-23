#!/usr/bin/env sh
# Build entry point on Vercel (`npm run vercel-build`).
# Production deploys apply pending migrations first. Preview builds never migrate. Once the owner steps
# in docs/DEPLOYMENT.md "Preview deployments" are done (deploy/push-env.mjs run since F-118, the
# production secrets rotated, old previews redeployed or deleted), a preview gets a database only from
# PREVIEW_DATABASE_URL, a separate preview database. Until then a preview may still reach production.
set -e

if [ "$VERCEL_ENV" = "production" ]; then
  tsx scripts/db-migrate.ts
  # Opt-in: (re)load the Northwind Robotics demo organization. Leave unset for real data.
  # Production never gets the demo password from the repository (F-144), so the seed needs a password
  # of your own in SEED_PASSWORD (12+ characters). Without one it is skipped, and the build goes on.
  if [ "$ALLOW_DEMO_SEED" = "1" ]; then
    if [ "${#SEED_PASSWORD}" -ge 12 ]; then
      tsx src/server/db/seed/index.ts
    else
      echo "Demo seed skipped: ALLOW_DEMO_SEED=1 needs SEED_PASSWORD with 12 or more characters (F-144)."
    fi
  fi
fi

next build
