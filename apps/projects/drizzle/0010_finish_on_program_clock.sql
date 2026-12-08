-- 0010 build finish day on the program clock (fix list F-32).
--
-- The finish triggers of 0006 date a build's first_finished_on and finished_on with now() in the
-- program's time zone. The app reads "today" from the program clock, which tests and the seed set to
-- a fixed day, so the two disagreed once the real date moved past it. The triggers now take the time
-- from the transaction setting `pm.now` when the app sets it (only while the program clock is
-- overridden, see src/server/db/program-clock.ts) and from now() otherwise. Production never sets
-- `pm.now`, so nothing changes there. Same triggers, same bodies otherwise. Safe to run again.
CREATE OR REPLACE FUNCTION "pm"."sync_build_finish"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE cat text; tz text; today date;
BEGIN
  SELECT s.category INTO cat FROM pm.statuses s WHERE s.id = NEW.status_id;
  SELECT coalesce(ps.timezone, oc.timezone, 'America/Chicago') INTO tz
    FROM pm.builds b LEFT JOIN pm.program_settings ps ON ps.program_id = b.program_id
    LEFT JOIN pm.org_calendar oc ON oc.org_id = b.org_id WHERE b.task_id = NEW.id;
  today := (coalesce(nullif(current_setting('pm.now', true), '')::timestamptz, now()) AT TIME ZONE tz)::date;
  IF cat = 'done' THEN
    UPDATE pm.builds SET first_finished_on = coalesce(first_finished_on, today),
                         finished_on = coalesce(finished_on, first_finished_on, today), updated_at = now(),
                         version = version + 1
     WHERE task_id = NEW.id AND finished_on IS NULL;
  ELSE
    UPDATE pm.builds SET finished_on = NULL, updated_at = now(), version = version + 1
     WHERE task_id = NEW.id AND finished_on IS NOT NULL;
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "pm"."init_build_finish"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE cat text; tz text; today date;
BEGIN
  IF NEW.finished_on IS NOT NULL THEN RETURN NEW; END IF;
  SELECT s.category INTO cat FROM pm.tasks t JOIN pm.statuses s ON s.id = t.status_id WHERE t.id = NEW.task_id;
  IF cat IS DISTINCT FROM 'done' THEN RETURN NEW; END IF;
  SELECT coalesce((SELECT ps.timezone FROM pm.program_settings ps WHERE ps.program_id = NEW.program_id),
                  (SELECT oc.timezone FROM pm.org_calendar oc WHERE oc.org_id = NEW.org_id),
                  'America/Chicago') INTO tz;
  today := (coalesce(nullif(current_setting('pm.now', true), '')::timestamptz, now()) AT TIME ZONE tz)::date;
  NEW.first_finished_on := coalesce(NEW.first_finished_on, today);
  NEW.finished_on := NEW.first_finished_on;
  RETURN NEW;
END $$;
