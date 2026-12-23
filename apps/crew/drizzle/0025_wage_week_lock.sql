-- 0025_wage_week_lock: a wage does not change under a week that is approved for payroll (DB-09).
--
-- `crew.wage_lock_guard()` refuses (KC006, wage_locked) adding, changing or removing a row of crew.person_wages
-- when the wage applies to a day the person has on an approved week: the days from its start date up to the
-- person's next wage. This is the rule `crew.rules_lock_guard()` (0006) has for labor rules. The ways to correct a
-- wage stay open: give the new wage a later start date, or reopen the week, change it and approve again.
--
-- Let through: a change that leaves the person, the start date and both amounts as they are (the note, the "sent to
-- Pulse" stamp), the purge (`SET LOCAL crew.allow_purge = 'on'`), and a person or an organization being deleted.
--
-- A wage and an approval saved at the same moment would not see each other. So a wage takes the organization's wage
-- lock shared, and an approval takes it alone (`crew.week_approval_wage_lock()`): the second one waits for the first.
-- No row changes here and no table changes. Safe to run again.
CREATE OR REPLACE FUNCTION "crew"."wage_touches_approved"(p_org uuid, p_person uuid, p_from date) RETURNS date LANGUAGE sql STABLE AS $$
  SELECT min(a."week_start")
  FROM "crew"."time_days" d
  JOIN "crew"."week_approvals" a
    ON a."org_id" = d."org_id" AND a."site_id" = d."site_id" AND a."week_start" = d."week_start" AND a."status" = 'approved'
  WHERE d."org_id" = p_org AND d."person_id" = p_person AND d."work_date" >= p_from
    AND d."work_date" < COALESCE(
      (SELECT min(w."effective_from") FROM "crew"."person_wages" w WHERE w."org_id" = p_org AND w."person_id" = p_person AND w."effective_from" > p_from),
      'infinity'::date)
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "crew"."wage_lock_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  hit date;
BEGIN
  IF current_setting('crew.allow_purge', true) = 'on' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM "crew"."people" WHERE "org_id" = OLD."org_id" AND "id" = OLD."person_id") THEN
    RETURN OLD;
  END IF;
  IF TG_OP = 'INSERT' AND EXISTS (
    SELECT 1 FROM "crew"."person_wages" w
    WHERE w."org_id" = NEW."org_id" AND w."person_id" = NEW."person_id" AND w."effective_from" = NEW."effective_from") THEN
    -- The insert will conflict: ON CONFLICT DO NOTHING changes nothing, and DO UPDATE fires the UPDATE check.
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE'
    AND (NEW."org_id", NEW."person_id", NEW."effective_from", NEW."wage_cents") = (OLD."org_id", OLD."person_id", OLD."effective_from", OLD."wage_cents")
    AND NEW."annual_salary_cents" IS NOT DISTINCT FROM OLD."annual_salary_cents" THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock_shared(hashtext('crew-wages:' || COALESCE(NEW."org_id", OLD."org_id")::text));
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    hit := "crew"."wage_touches_approved"(OLD."org_id", OLD."person_id", OLD."effective_from");
  END IF;
  IF hit IS NULL AND TG_OP IN ('INSERT', 'UPDATE') THEN
    hit := "crew"."wage_touches_approved"(NEW."org_id", NEW."person_id", NEW."effective_from");
  END IF;
  IF hit IS NOT NULL THEN
    RAISE EXCEPTION 'wage_locked: a wage for the approved week of %', hit USING ERRCODE = 'KC006';
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "person_wages_week_lock" ON "crew"."person_wages";
--> statement-breakpoint
CREATE TRIGGER "person_wages_week_lock" BEFORE INSERT OR UPDATE OR DELETE ON "crew"."person_wages"
  FOR EACH ROW EXECUTE FUNCTION "crew"."wage_lock_guard"();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "crew"."week_approval_wage_lock"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."status" = 'approved' THEN
    PERFORM pg_advisory_xact_lock(hashtext('crew-wages:' || NEW."org_id"::text));
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "week_approvals_wage_lock" ON "crew"."week_approvals";
--> statement-breakpoint
CREATE TRIGGER "week_approvals_wage_lock" BEFORE INSERT OR UPDATE OF "status" ON "crew"."week_approvals"
  FOR EACH ROW EXECUTE FUNCTION "crew"."week_approval_wage_lock"();
