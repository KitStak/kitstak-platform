-- Launch (2026-12-02): ledger becomes a licensable module. Pulse 0000 narrows the core.entitlements module
-- CHECK to four values on a fresh database, and this app migrates after Pulse, so it re-adds the full
-- list (kept in lockstep with ENTITLEMENT_MODULES in @kitstak/db and @kitstak/db 0015).
DO $$
BEGIN
  IF to_regclass('core.entitlements') IS NOT NULL THEN
    ALTER TABLE "core"."entitlements" DROP CONSTRAINT IF EXISTS "entitlements_module_check";
    ALTER TABLE "core"."entitlements" ADD CONSTRAINT "entitlements_module_check"
      CHECK ("module" IN ('crm', 'wms', 'projects', 'pulse', 'crew', 'ledger'));
  END IF;
END $$;
