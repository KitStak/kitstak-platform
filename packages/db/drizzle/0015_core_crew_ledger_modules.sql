-- KitStak Crew and Ledger launch (2026-12-02): they become the fifth and sixth licensable modules.
-- Widen the core.entitlements module CHECK (kept in lockstep with ENTITLEMENT_MODULES in
-- src/schema/core/billing.ts and MODULES in @kitstak/entitlements). Drop + re-add is idempotent.
-- Pulse 0000 narrows this CHECK to four values on a fresh database, so the Crew and Ledger
-- migrations re-assert the full list (they migrate after Pulse).
ALTER TABLE "core"."entitlements" DROP CONSTRAINT IF EXISTS "entitlements_module_check";
--> statement-breakpoint
ALTER TABLE "core"."entitlements" ADD CONSTRAINT "entitlements_module_check"
  CHECK ("module" IN ('crm', 'wms', 'projects', 'pulse', 'crew', 'ledger'));
--> statement-breakpoint
-- Crew is priced per person on the floor: the plan's paid people count, beside seats and warehouses.
ALTER TABLE "core"."billing_subscriptions" ADD COLUMN IF NOT EXISTS "people" integer NOT NULL DEFAULT 1;
