-- One revenue source per job (docs/pulse/SPEC.md 4.8, fixes F-08 and F-65).
--
-- A job earns from one place only:
--   jobs.revenue_source = 'pulse'     the job's own pricing (per unit, fixed, hourly), its services and
--                                     typed revenue, and for a program job the Projects build lines.
--                                     The default, so every job that exists keeps earning as before.
--   jobs.revenue_source = 'wms_bill'  a warehouse (3PL) client's job: its revenue is the client's
--                                     warehouse bill lines (approved and draft), booked by the WMS sync.
--                                     Its own unit price or fixed price earns nothing, and program build
--                                     revenue is never booked on it. The job is tied to one warehouse
--                                     client through its `wms_client` link, and a warehouse client has at
--                                     most one live `wms_bill` job (checked in the domain layer, which
--                                     takes an advisory lock per client, because the client sits on the
--                                     link and not on the job).
--   jobs_revenue_source_idx           finds the warehouse bill jobs of a workspace for the sync.
--
-- `settings.wms_billing_ops_in_profit` was stored and never used. Bill lines now reach profit only
-- through a `wms_bill` job, so the column is retired: nothing reads or writes it any more. It is kept
-- (not dropped) so a server still running the old code during a deploy can read its settings row.
--
-- No row changes: every job reads 'pulse'. Safe to run again.
ALTER TABLE "pulse"."jobs" ADD COLUMN IF NOT EXISTS "revenue_source" text NOT NULL DEFAULT 'pulse';
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'jobs_revenue_source_check' AND conrelid = 'pulse.jobs'::regclass) THEN
    ALTER TABLE "pulse"."jobs" ADD CONSTRAINT "jobs_revenue_source_check" CHECK ("revenue_source" IN ('pulse', 'wms_bill'));
  END IF;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "jobs_revenue_source_idx" ON "pulse"."jobs" ("org_id") WHERE "revenue_source" = 'wms_bill' AND "deleted_at" IS NULL;
--> statement-breakpoint
COMMENT ON COLUMN "pulse"."settings"."wms_billing_ops_in_profit" IS 'Retired by 0020_revenue_source: warehouse bill lines reach profit only through a job whose revenue_source is wms_bill. Not read or written.';
