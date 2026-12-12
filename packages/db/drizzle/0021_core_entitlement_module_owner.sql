/*
 * 0021_core_entitlement_module_owner: one owner for the list of licensable apps (AF-14, T-07).
 *
 * Until now five migration runners redefined `core.entitlements_module_check` (core 0000, 0004,
 * 0006, 0007, 0015; Projects 0000; Pulse 0000; Crew 0004; Ledger 0005), and on a fresh database the
 * last one to run decided the list. From here the list has one owner: this runner, with the
 * constraint `entitlements_module_known`, kept equal to `ENTITLEMENT_MODULES` in
 * src/schema/core/billing.ts (and so to `MODULES` in @kitstak/entitlements) by
 * src/entitlement-module-check.test.ts and the matrix's database check. A new app is one new core
 * migration that redefines this constraint; no app migration touches it.
 *
 * The old name is dropped here. On a fresh database the shipped Projects, Pulse, Crew and Ledger
 * migrations still run after core and add the old name back with their own lists, so Crew 0013 and
 * Ledger 0019 drop it once more (they migrate last). After a full run only this constraint is left.
 *
 * Safe to run again: drop if exists, then add.
 */
ALTER TABLE "core"."entitlements" DROP CONSTRAINT IF EXISTS "entitlements_module_known";
--> statement-breakpoint
ALTER TABLE "core"."entitlements" ADD CONSTRAINT "entitlements_module_known"
  CHECK ("module" IN ('crm', 'wms', 'projects', 'pulse', 'crew', 'ledger'));
--> statement-breakpoint
ALTER TABLE "core"."entitlements" DROP CONSTRAINT IF EXISTS "entitlements_module_check";
