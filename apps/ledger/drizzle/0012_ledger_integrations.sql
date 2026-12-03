/*
 * 0011_ledger_integrations: Phase 9, invoices from WMS bills, Pulse and programs (docs/ledger/SPEC.md 4.5.10, 9).
 *
 * 1. `invoice_lines.source_ref`: the line's own source key (`wms:line:<id>`, `pulse:job:<id>`,
 *    `pulse:client:<id>`, `pmv:<program>:<variant>:<period>`, a program fee ref). A draft rewrites its
 *    lines on every save, so the key rides on the line itself and the line keeps its amount from the
 *    source (`amount_from_source`) across saves. The `invoice_sources` rows of an invoice name lines by
 *    this key in `meta.lineRef` and leave `invoice_line_id` empty, so rewriting lines never drops them.
 * 2. `invoices.source_flag`: the plain sentence Ledger shows when a sibling changed a source after the
 *    invoice was sent ("WMS changed bill B-2041 after INV-1042 was sent. Credit or invoice the
 *    difference."), when it was raised, and who marked it handled. Ledger changes nothing on its own.
 * 3. `bridge_events.kind` gains `pm_program_changed` (a program's output or fees changed in Projects).
 * 4. `program_billing.last_period_start`: the period a program invoice was last drafted for.
 *
 * No money column changes, so the closed month guard (KL003) is untouched. Safe to run again.
 */
ALTER TABLE "ledger"."invoice_lines" ADD COLUMN IF NOT EXISTS "source_ref" text;
--> statement-breakpoint
ALTER TABLE "ledger"."invoice_lines" DROP CONSTRAINT IF EXISTS "invoice_lines_source_ref_check";
--> statement-breakpoint
ALTER TABLE "ledger"."invoice_lines" ADD CONSTRAINT "invoice_lines_source_ref_check" CHECK ("source_ref" IS NULL OR (btrim("source_ref") <> '' AND length("source_ref") <= 200));
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "invoice_lines_source_ref_idx" ON "ledger"."invoice_lines" ("org_id", "source_ref") WHERE "source_ref" IS NOT NULL;
--> statement-breakpoint
ALTER TABLE "ledger"."invoices" ADD COLUMN IF NOT EXISTS "source_flag" text;
--> statement-breakpoint
ALTER TABLE "ledger"."invoices" ADD COLUMN IF NOT EXISTS "source_flagged_at" timestamptz;
--> statement-breakpoint
ALTER TABLE "ledger"."invoices" ADD COLUMN IF NOT EXISTS "source_flag_cleared_at" timestamptz;
--> statement-breakpoint
ALTER TABLE "ledger"."invoices" ADD COLUMN IF NOT EXISTS "source_flag_cleared_by" uuid REFERENCES "core"."user"("id") ON DELETE SET NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "invoices_source_flag_idx" ON "ledger"."invoices" ("org_id") WHERE "source_flag" IS NOT NULL AND "deleted_at" IS NULL;
--> statement-breakpoint
ALTER TABLE "ledger"."bridge_events" DROP CONSTRAINT IF EXISTS "bridge_events_kind_check";
--> statement-breakpoint
ALTER TABLE "ledger"."bridge_events" ADD CONSTRAINT "bridge_events_kind_check"
  CHECK ("kind" IN ('wms_bill_sent', 'wms_bill_changed', 'crew_hours_approved', 'pulse_month_changed', 'pm_program_changed'));
--> statement-breakpoint
ALTER TABLE "ledger"."program_billing" ADD COLUMN IF NOT EXISTS "last_period_start" date;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "invoice_sources_ref_idx" ON "ledger"."invoice_sources" ("org_id", "source_type", "source_ref");
