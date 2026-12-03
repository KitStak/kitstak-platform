-- KitStak Ledger links (docs/ledger/SPEC.md 9.5, 9.8). Ledger turns a collections follow up and a
-- month end close task into a Projects task through @kitstak/pm-bridge (createTaskFromExternal).
-- The task links back to the Ledger invoice (`ledger_invoice`, target id = the invoice id) or to
-- the close task (`ledger_close_task`, target id = the close task id), so the task shows a chip
-- that opens the invoice or the close. Never an amount: Projects shows nothing with money.
--
-- Widens the target type CHECKs on pm.integration_links and pm.integration_events, and adds
-- `ledger` as an event source (the task_created row Ledger writes).
ALTER TABLE "pm"."integration_links" DROP CONSTRAINT IF EXISTS "integration_links_target_type_check";--> statement-breakpoint
ALTER TABLE "pm"."integration_links" ADD CONSTRAINT "integration_links_target_type_check"
  CHECK ("target_type" IN ('crm_item', 'crm_account', 'core_customer', 'wms_order', 'wms_work_order', 'wms_receipt', 'wms_count', 'ledger_invoice', 'ledger_close_task'));--> statement-breakpoint
ALTER TABLE "pm"."integration_events" DROP CONSTRAINT IF EXISTS "integration_events_target_type_check";--> statement-breakpoint
ALTER TABLE "pm"."integration_events" ADD CONSTRAINT "integration_events_target_type_check"
  CHECK ("target_type" IS NULL OR "target_type" IN ('crm_item', 'crm_account', 'core_customer', 'wms_order', 'wms_work_order', 'wms_receipt', 'wms_count', 'ledger_invoice', 'ledger_close_task'));--> statement-breakpoint
ALTER TABLE "pm"."integration_events" DROP CONSTRAINT IF EXISTS "integration_events_source_check";--> statement-breakpoint
ALTER TABLE "pm"."integration_events" ADD CONSTRAINT "integration_events_source_check"
  CHECK ("source" IN ('crm', 'wms', 'portal', 'projects', 'ledger'));
