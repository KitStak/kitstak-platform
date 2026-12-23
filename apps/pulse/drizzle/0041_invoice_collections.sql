-- Cash collected per Ledger invoice (EVT-06, OR-142). Pulse kept what Ledger billed and not what was
-- paid. One row per sent invoice, written only by the Ledger pull (src/server/domain/sync-ledger.ts):
-- collected_cents is money received and applied, so credits and write offs lower the balance and are
-- never counted as cash. The table feeds no profit, no rollup and no closed month.
-- invoice_id and core_customer_id name rows of other apps, so they carry no foreign key.
--
-- Pulse also consumes invoice.paid.v1 from Ledger. Read only, as in 0036.
-- RLS like 0007 (one policy on org_id). No row is touched. Safe to run again.
CREATE TABLE IF NOT EXISTS "pulse"."invoice_collections" (
  "id"               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id"           uuid NOT NULL REFERENCES "core"."organization"("id") ON DELETE CASCADE,
  "invoice_id"       uuid NOT NULL,
  "core_customer_id" uuid NOT NULL,
  "invoice_number"   text,
  "issue_date"       date NOT NULL,
  "currency"         text NOT NULL CHECK ("currency" ~ '^[A-Z]{3}$'),
  "total_cents"      bigint NOT NULL,
  "collected_cents"  bigint NOT NULL CHECK ("collected_cents" >= 0),
  "balance_cents"    bigint NOT NULL,
  "created_at"       timestamptz NOT NULL DEFAULT now(),
  "updated_at"       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "invoice_collections_org_id_id_key" UNIQUE ("org_id", "id"),
  CONSTRAINT "invoice_collections_invoice_key" UNIQUE ("org_id", "invoice_id")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "invoice_collections_issue_idx" ON "pulse"."invoice_collections" ("org_id", "issue_date");
--> statement-breakpoint
ALTER TABLE "pulse"."invoice_collections" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "pulse_org_isolation" ON "pulse"."invoice_collections";
--> statement-breakpoint
CREATE POLICY "pulse_org_isolation" ON "pulse"."invoice_collections" AS PERMISSIVE FOR ALL TO PUBLIC
  USING ("org_id" = (SELECT NULLIF(current_setting('pulse.org_id', true), '')::uuid))
  WITH CHECK ("org_id" = (SELECT NULLIF(current_setting('pulse.org_id', true), '')::uuid));
--> statement-breakpoint
DO $$
BEGIN
 IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='pulse_app') THEN RETURN; END IF;
 GRANT SELECT, INSERT, UPDATE, DELETE ON "pulse"."invoice_collections" TO pulse_app;
 DROP POLICY IF EXISTS pulse_workflow_read ON core.event_outbox;
 CREATE POLICY pulse_workflow_read ON core.event_outbox FOR SELECT TO pulse_app
 USING(org_id=nullif(current_setting('pulse.org_id',true),'')::uuid
 AND (source,kind) IN (('wms','work_order.released.v1'),('wms','shipment.confirmed.v1'),('crew','time_entry.approved.v1'),('projects','production.completed.v1'),('ledger','invoice.paid.v1')));
END $$;
