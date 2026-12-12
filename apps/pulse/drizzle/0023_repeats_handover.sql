-- Who makes repeating company costs, Pulse or KitStak Ledger, and the day Pulse took them back
-- (F-130, docs/integration/OVERHEAD.md 3).
--
-- While Ledger is at full access its recurring bills make the repeating costs and Pulse makes none.
-- When Ledger goes view only Pulse makes them again, but only the runs dated on or after the day it
-- took them back, so a month Ledger already covered is never made by both apps:
--   settings.repeats_made_by      'pulse' or 'ledger': who made them at the last run of the tick
--                                 (written only when it changes). Null until the first run.
--   settings.repeats_pulse_since  the first day Pulse made them again after Ledger made them. Null
--                                 when Ledger never made them: Pulse makes every month from the
--                                 repeating cost's first month, as before.
-- No row is touched, so nothing changes until the next tick. Safe to run again.
ALTER TABLE "pulse"."settings" ADD COLUMN IF NOT EXISTS "repeats_made_by" text;
--> statement-breakpoint
ALTER TABLE "pulse"."settings" DROP CONSTRAINT IF EXISTS "settings_repeats_made_by_check";
--> statement-breakpoint
ALTER TABLE "pulse"."settings" ADD CONSTRAINT "settings_repeats_made_by_check" CHECK ("repeats_made_by" IS NULL OR "repeats_made_by" IN ('pulse','ledger'));
--> statement-breakpoint
ALTER TABLE "pulse"."settings" ADD COLUMN IF NOT EXISTS "repeats_pulse_since" date;
