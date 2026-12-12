-- 0014_core_entitlement_revokes: a staff revoke sticks (F-124).
--
-- core.entitlements.revoked_at is set by a staff revoke (@kitstak/entitlements revokeModule).
-- While it is set, trials and the billing sync never change the row.
--
-- Mirror of packages/db/drizzle/0020_core_entitlement_revokes.sql (guarded, idempotent): on the
-- shared platform database whichever runs first adds the column and the other is a no-op; on a
-- WMS-only database (PGlite tests, local dev) this adds it to the table 0010 built.
ALTER TABLE "core"."entitlements" ADD COLUMN IF NOT EXISTS "revoked_at" timestamptz;
