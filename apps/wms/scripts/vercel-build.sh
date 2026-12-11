#!/usr/bin/env sh
# Build entry point on Vercel (`npm run vercel-build`).
# Production deploys apply pending migrations first: the frozen drizzle/ stream, then every
# TENANT_MIGRATIONS entry on `wms` and each org's warehouse schema (src/server/tenancy).
# A failed migration fails the build, so code that needs a new column never goes live without it.
# Preview builds never migrate. Once the owner steps in docs/DEPLOYMENT.md "Preview deployments" are
# done (deploy/push-env.mjs run since F-118, the production secrets rotated, old previews
# redeployed or deleted), a preview gets a database only from PREVIEW_DATABASE_URL, a separate
# preview database. Until then a preview may still reach production.
set -e

if [ "$VERCEL_ENV" = "production" ]; then
  tsx src/server/db/migrate.ts
fi

next build
