-- 0026_approval_race: a labor rule or a punch, and the approval of its week, wait for each other (F-183).
--
-- `crew.rules_lock_guard()` and `crew.week_lock_guard()` (0006) refuse a change under an approved week, but a change
-- and an approval saved at the same moment did not see each other. Each guard now takes a lock shared, and an
-- approval takes the same lock alone, so the second one waits for the first:
--   1. rules, one per organization: a rule can cover many weeks
--   2. hours, one per organization and week: a punch waits only for an approval of its own week
--   3. wages, one per organization (0025)
-- An approval always takes them in this order. That is what keeps it from deadlocking: a rule save holds 1 and then
-- takes 2, a punch takes 2 before it writes, and a wage takes only 3. `approveWeek` takes 1 and 2 before it reads the
-- hours. The rest of the two guards is as it was.
-- No rows and no tables change. Safe to run again.
CREATE OR REPLACE FUNCTION "crew"."week_hours_key"(p_org uuid, p_week date) RETURNS int LANGUAGE sql STABLE AS $$
  SELECT hashtext('crew-hours:' || p_org::text || ':' || to_char(p_week, 'YYYY-MM-DD'))
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "crew"."rules_lock_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  r_org uuid;
  r_site uuid;
  r_from date;
  hit date;
  rec record;
BEGIN
  IF current_setting('crew.allow_purge', true) = 'on' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM "core"."organization" WHERE "id" = OLD."org_id") THEN
    RETURN OLD;
  END IF;
  PERFORM pg_advisory_xact_lock_shared(hashtext('crew-rules:' || COALESCE(NEW."org_id", OLD."org_id")::text));
  FOR rec IN SELECT * FROM (VALUES (CASE WHEN TG_OP IN ('UPDATE', 'DELETE') THEN to_jsonb(OLD) END), (CASE WHEN TG_OP IN ('INSERT', 'UPDATE') THEN to_jsonb(NEW) END)) AS v(row_json) WHERE row_json IS NOT NULL LOOP
    IF TG_TABLE_NAME = 'site_rules' AND TG_OP = 'INSERT' AND EXISTS (
      SELECT 1 FROM "crew"."site_rules" s
      WHERE s."org_id" = (rec.row_json ->> 'org_id')::uuid AND s."site_id" = (rec.row_json ->> 'site_id')::uuid AND s."effective_from" = (rec.row_json ->> 'effective_from')::date) THEN
      -- The insert will conflict: ON CONFLICT DO NOTHING changes nothing, and DO UPDATE fires the UPDATE check.
      CONTINUE;
    END IF;
    IF TG_TABLE_NAME = 'site_rules' THEN
      r_org := (rec.row_json ->> 'org_id')::uuid;
      r_site := (rec.row_json ->> 'site_id')::uuid;
      r_from := (rec.row_json ->> 'effective_from')::date;
    ELSE
      SELECT s."org_id", s."site_id", s."effective_from" INTO r_org, r_site, r_from
      FROM "crew"."site_rules" s
      WHERE s."org_id" = (rec.row_json ->> 'org_id')::uuid AND s."id" = (rec.row_json ->> 'site_rule_id')::uuid;
      IF r_org IS NULL THEN
        CONTINUE;
      END IF;
    END IF;
    hit := "crew"."rule_touches_approved"(r_org, r_site, r_from);
    IF hit IS NOT NULL THEN
      RAISE EXCEPTION 'week_locked: rules for the approved week of %', hit USING ERRCODE = 'KC005';
    END IF;
  END LOOP;
  RETURN COALESCE(NEW, OLD);
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "crew"."week_lock_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  person_col text := CASE WHEN TG_TABLE_NAME = 'punch_edits' THEN 'edited_by' ELSE 'created_by' END;
BEGIN
  IF current_setting('crew.allow_purge', true) = 'on' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM "core"."organization" WHERE "id" = OLD."org_id") THEN
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE'
    AND (to_jsonb(NEW) - person_col - 'updated_at') = (to_jsonb(OLD) - person_col - 'updated_at')
    AND jsonb_typeof(to_jsonb(NEW) -> person_col) = 'null' THEN
    -- The 0001 rule: a deleted login blanks its name on old rows, nothing else changes.
    RETURN NEW;
  END IF;
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    PERFORM pg_advisory_xact_lock_shared("crew"."week_hours_key"(OLD."org_id", OLD."week_start"));
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    PERFORM pg_advisory_xact_lock_shared("crew"."week_hours_key"(NEW."org_id", NEW."week_start"));
  END IF;
  IF TG_OP IN ('UPDATE', 'DELETE') AND "crew"."week_is_approved"(OLD."org_id", OLD."site_id", OLD."week_start") THEN
    RAISE EXCEPTION 'week_locked: the week of % is approved', OLD."week_start" USING ERRCODE = 'KC005';
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') AND "crew"."week_is_approved"(NEW."org_id", NEW."site_id", NEW."week_start") THEN
    RAISE EXCEPTION 'week_locked: the week of % is approved', NEW."week_start" USING ERRCODE = 'KC005';
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "crew"."week_approval_wage_lock"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."status" = 'approved' THEN
    PERFORM pg_advisory_xact_lock(hashtext('crew-rules:' || NEW."org_id"::text));
    PERFORM pg_advisory_xact_lock("crew"."week_hours_key"(NEW."org_id", NEW."week_start"));
    PERFORM pg_advisory_xact_lock(hashtext('crew-wages:' || NEW."org_id"::text));
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'crew_app') THEN
    GRANT EXECUTE ON FUNCTION "crew"."week_hours_key"(uuid, date) TO crew_app;
  END IF;
EXCEPTION
  WHEN insufficient_privilege THEN
    RAISE NOTICE 'crew 0026: skipped the crew_app grant (not allowed for %).', current_user;
END $$;
