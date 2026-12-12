-- The list of licensable apps on core.entitlements has one owner: @kitstak/db, constraint
-- entitlements_module_known (packages/db/drizzle/0021_core_entitlement_module_owner.sql, AF-14, T-07).
-- On a fresh database the shipped launch migrations of Projects, Pulse, Crew and Ledger run after
-- core and add the old entitlements_module_check back with their own lists. Ledger migrates after them,
-- so it drops that copy. Crew and Ledger both do this, whichever of the two runs last. Never add a
-- module CHECK in an app migration again.
DO $$
BEGIN
  IF to_regclass('core.entitlements') IS NOT NULL THEN
    ALTER TABLE "core"."entitlements" DROP CONSTRAINT IF EXISTS "entitlements_module_check";
  END IF;
END $$;
