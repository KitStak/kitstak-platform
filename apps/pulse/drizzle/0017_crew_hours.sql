-- Approved Crew hours as paid hours (docs/crew/SPEC.md 8.2, flow out 1).
--
-- KitStak Crew approves a site week of time cards. Pulse reads the approved hours through
-- @kitstak/crew-bridge (`src/server/domain/sync-crew.ts`) and writes them as time punches with
-- `source = 'crew'` and `source_ref = crew:<person_id>:<work_date>:<labor_class_id>`, so the payroll
-- check and "Paid time not on any job" work with no file. This adds:
--   time_punches.source   may be 'crew' (the other stream tables do not change)
--   sync_state.source     may be 'crew' (the lease and last run of the Crew sync)
--   sync_runs.source      may be 'crew'
-- Nothing else changes and no row is touched. Safe to run again.
ALTER TABLE "pulse"."time_punches" DROP CONSTRAINT IF EXISTS "time_punches_source_check";
--> statement-breakpoint
ALTER TABLE "pulse"."time_punches" ADD CONSTRAINT "time_punches_source_check"
  CHECK ("source" IN ('manual','csv','wms','crm','projects','punch','system','sample','crew'));
--> statement-breakpoint
ALTER TABLE "pulse"."sync_state" DROP CONSTRAINT IF EXISTS "sync_state_source_check";
--> statement-breakpoint
ALTER TABLE "pulse"."sync_state" ADD CONSTRAINT "sync_state_source_check" CHECK ("source" IN ('wms', 'crm', 'projects', 'crew'));
--> statement-breakpoint
ALTER TABLE "pulse"."sync_runs" DROP CONSTRAINT IF EXISTS "sync_runs_source_check";
--> statement-breakpoint
ALTER TABLE "pulse"."sync_runs" ADD CONSTRAINT "sync_runs_source_check" CHECK ("source" IN ('wms', 'crm', 'projects', 'crew'));
