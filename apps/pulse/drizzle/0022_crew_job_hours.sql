-- Approved Crew job hours as Log work lines, behind a workspace switch (docs/crew/SPEC.md 8.2, owner
-- approved exception of 2026-12-10 to decision 0.2 item 3).
--
-- With the switch on, `src/server/domain/sync-crew.ts` shares each approved Crew day out over the
-- Pulse jobs the person clocked onto, and writes one production entry per job, day and labor class
-- with `source = 'crew'` and `source_ref = crew:job:<job_id>:<work_date>:<labor_class_id>`. This adds:
--   <stream table>.source            may be 'crew' (every stream table, so the CHECKs stay one list;
--                                    time_punches has taken 'crew' since 0017)
--   settings.crew_auto_job_hours     off by default: Crew job hours stay suggestions until an owner
--                                    or admin turns it on for the workspace
--   settings.crew_auto_job_hours_since  when it was last turned on. A new line is made only for a Crew
--                                    week approved after that, so turning it on fills in nothing
--                                    that came before (no backfill)
-- No row is touched. Safe to run again.
DO $$
DECLARE
  t text;
  stream_tables text[] := ARRAY['production_entries','indirect_entries','paid_hours','material_usage','cost_entries','revenue_entries','vas_entries',
    'clients','jobs','labor_rates','items','vas_services','standards','targets'];
BEGIN
  FOREACH t IN ARRAY stream_tables LOOP
    EXECUTE format('ALTER TABLE "pulse".%I DROP CONSTRAINT IF EXISTS %I', t, t || '_source_check');
    EXECUTE format($f$ALTER TABLE "pulse".%I ADD CONSTRAINT %I CHECK ("source" IN ('manual','csv','wms','crm','projects','punch','system','sample','ledger','crew'))$f$, t, t || '_source_check');
  END LOOP;
END $$;
--> statement-breakpoint
ALTER TABLE "pulse"."settings" ADD COLUMN IF NOT EXISTS "crew_auto_job_hours" boolean NOT NULL DEFAULT false;
--> statement-breakpoint
ALTER TABLE "pulse"."settings" ADD COLUMN IF NOT EXISTS "crew_auto_job_hours_since" timestamptz;
