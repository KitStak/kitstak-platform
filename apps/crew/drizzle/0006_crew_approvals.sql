-- KitStak Crew, Phase 4: approve hours and export (docs/crew/SPEC.md 4.6, 5.4 week_approvals and payroll_exports, 7.1, 12 Phase 4).
-- Hand written (never drizzle-kit push); mirrored for types in apps/crew/src/server/db/schema/clock.ts.
--
-- Tables: week_approvals (one row per site and week), payroll_exports (the export log). Same house rules
-- as 0000: org scoped rows, UNIQUE (org_id, id), composite FKs to crew parents, user columns ON DELETE SET
-- NULL, row level security with the crew_org_isolation policy.
--
-- Beyond the 5.4 column list:
--   * `week_approvals.version` for the screens, and `approved_minutes` and `people` (what was approved,
--     shown on the export page without reading every time card again).
--   * `payroll_exports.weeks jsonb`: one entry per site and week in the file with the hours hash it had,
--     so "This week changed after it was exported" is told per week; `total_minutes` and `total_hours100`
--     for the log; `file_name`.
--
-- The week lock (SPEC 4.6): `crew.week_lock_guard()` raises `week_locked` (KC005) on any INSERT, UPDATE
-- or DELETE of crew.punches or crew.punch_edits whose (site_id, week_start) has an approved row, checked
-- for both OLD and NEW. It lets through the purge (`SET LOCAL crew.allow_purge = 'on'`), the org cascade,
-- and the 0001 rule (a person column going to null when that login is deleted, nothing else changed).
-- `crew.rules_lock_guard()` refuses a labor rule change (site_rules, break_rules) that would apply to an
-- approved week: the weeks from the rule's effective date up to the next rule of that site.
--
-- Safe to run again: every statement checks before it adds.
CREATE TABLE IF NOT EXISTS "crew"."week_approvals" (
  "id"               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id"           uuid NOT NULL REFERENCES "core"."organization"("id") ON DELETE CASCADE,
  "site_id"          uuid NOT NULL,
  "week_start"       date NOT NULL,
  "status"           text NOT NULL DEFAULT 'approved' CHECK ("status" IN ('approved', 'reopened')),
  "approved_by"      uuid REFERENCES "core"."user"("id") ON DELETE SET NULL,
  "approved_at"      timestamptz NOT NULL DEFAULT now(),
  "accepted"         jsonb NOT NULL DEFAULT '[]'::jsonb,
  "reopened_by"      uuid REFERENCES "core"."user"("id") ON DELETE SET NULL,
  "reopened_at"      timestamptz,
  "reopen_reason"    text CHECK ("reopen_reason" IS NULL OR length(btrim("reopen_reason")) >= 3),
  "approve_count"    int NOT NULL DEFAULT 1 CHECK ("approve_count" >= 1),
  "hours_hash"       text NOT NULL,
  "approved_minutes" int NOT NULL DEFAULT 0 CHECK ("approved_minutes" >= 0),
  "people"           int NOT NULL DEFAULT 0 CHECK ("people" >= 0),
  "version"          int NOT NULL DEFAULT 1,
  "created_at"       timestamptz NOT NULL DEFAULT now(),
  "updated_at"       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "week_approvals_org_id_id_key" UNIQUE ("org_id", "id"),
  CONSTRAINT "week_approvals_site_week_key" UNIQUE ("org_id", "site_id", "week_start"),
  CONSTRAINT "week_approvals_reopen_shape" CHECK ("status" = 'approved' OR ("reopened_at" IS NOT NULL AND "reopen_reason" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crew"."payroll_exports" (
  "id"                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id"             uuid NOT NULL REFERENCES "core"."organization"("id") ON DELETE CASCADE,
  "format"             text NOT NULL CHECK ("format" IN ('generic_week', 'generic_day', 'qbo_payroll')),
  "site_ids"           uuid[] NOT NULL,
  "week_start"         date NOT NULL,
  "week_end"           date NOT NULL,
  "weeks"              jsonb NOT NULL DEFAULT '[]'::jsonb,
  "row_count"          int NOT NULL CHECK ("row_count" >= 0),
  "total_minutes"      int NOT NULL DEFAULT 0 CHECK ("total_minutes" >= 0),
  "total_hours100"     bigint NOT NULL DEFAULT 0 CHECK ("total_hours100" >= 0),
  "hours_hash"         text NOT NULL,
  "file_name"          text NOT NULL,
  "file_attachment_id" uuid,
  "created_by"         uuid REFERENCES "core"."user"("id") ON DELETE SET NULL,
  "created_at"         timestamptz NOT NULL DEFAULT now(),
  "updated_at"         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "payroll_exports_org_id_id_key" UNIQUE ("org_id", "id"),
  CONSTRAINT "payroll_exports_range" CHECK ("week_end" >= "week_start")
);
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'week_approvals_site_id_fkey' AND connamespace = 'crew'::regnamespace) THEN
    ALTER TABLE "crew"."week_approvals" ADD CONSTRAINT "week_approvals_site_id_fkey" FOREIGN KEY ("org_id", "site_id") REFERENCES "crew"."sites" ("org_id", "id") ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payroll_exports_file_attachment_id_fkey' AND connamespace = 'crew'::regnamespace) THEN
    ALTER TABLE "crew"."payroll_exports" ADD CONSTRAINT "payroll_exports_file_attachment_id_fkey" FOREIGN KEY ("org_id", "file_attachment_id") REFERENCES "crew"."attachments" ("org_id", "id");
  END IF;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "week_approvals_week_idx" ON "crew"."week_approvals" ("org_id", "week_start");
CREATE INDEX IF NOT EXISTS "payroll_exports_week_idx" ON "crew"."payroll_exports" ("org_id", "week_start");
CREATE INDEX IF NOT EXISTS "payroll_exports_created_idx" ON "crew"."payroll_exports" ("org_id", "created_at" DESC);
--> statement-breakpoint
-- The week lock ----------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION "crew"."week_is_approved"(p_org uuid, p_site uuid, p_week date) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM "crew"."week_approvals"
    WHERE "org_id" = p_org AND "site_id" = p_site AND "week_start" = p_week AND "status" = 'approved'
  )
$$;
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
  IF TG_OP IN ('UPDATE', 'DELETE') AND "crew"."week_is_approved"(OLD."org_id", OLD."site_id", OLD."week_start") THEN
    RAISE EXCEPTION 'week_locked: the week of % is approved', OLD."week_start" USING ERRCODE = 'KC005';
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') AND "crew"."week_is_approved"(NEW."org_id", NEW."site_id", NEW."week_start") THEN
    RAISE EXCEPTION 'week_locked: the week of % is approved', NEW."week_start" USING ERRCODE = 'KC005';
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "punches_week_lock" ON "crew"."punches";
--> statement-breakpoint
CREATE TRIGGER "punches_week_lock" BEFORE INSERT OR UPDATE OR DELETE ON "crew"."punches"
  FOR EACH ROW EXECUTE FUNCTION "crew"."week_lock_guard"();
--> statement-breakpoint
DROP TRIGGER IF EXISTS "punch_edits_week_lock" ON "crew"."punch_edits";
--> statement-breakpoint
CREATE TRIGGER "punch_edits_week_lock" BEFORE INSERT OR UPDATE OR DELETE ON "crew"."punch_edits"
  FOR EACH ROW EXECUTE FUNCTION "crew"."week_lock_guard"();
--> statement-breakpoint
-- Labor rules inside approved weeks ---------------------------------------------------------------
-- A rule row applies to the weeks from its effective date up to the next rule of the same site.
CREATE OR REPLACE FUNCTION "crew"."rule_touches_approved"(p_org uuid, p_site uuid, p_from date) RETURNS date LANGUAGE sql STABLE AS $$
  SELECT min(a."week_start")
  FROM "crew"."week_approvals" a
  WHERE a."org_id" = p_org AND a."site_id" = p_site AND a."status" = 'approved' AND a."week_start" >= p_from
    AND a."week_start" < COALESCE(
      (SELECT min(r."effective_from") FROM "crew"."site_rules" r WHERE r."org_id" = p_org AND r."site_id" = p_site AND r."effective_from" > p_from),
      'infinity'::date)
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
DROP TRIGGER IF EXISTS "site_rules_week_lock" ON "crew"."site_rules";
--> statement-breakpoint
CREATE TRIGGER "site_rules_week_lock" BEFORE INSERT OR UPDATE OR DELETE ON "crew"."site_rules"
  FOR EACH ROW EXECUTE FUNCTION "crew"."rules_lock_guard"();
--> statement-breakpoint
DROP TRIGGER IF EXISTS "break_rules_week_lock" ON "crew"."break_rules";
--> statement-breakpoint
CREATE TRIGGER "break_rules_week_lock" BEFORE INSERT OR UPDATE OR DELETE ON "crew"."break_rules"
  FOR EACH ROW EXECUTE FUNCTION "crew"."rules_lock_guard"();
--> statement-breakpoint
-- Row level security: the 0000 policy on each new table.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['week_approvals', 'payroll_exports'] LOOP
    EXECUTE format('ALTER TABLE "crew".%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS "crew_org_isolation" ON "crew".%I', t);
    EXECUTE format(
      'CREATE POLICY "crew_org_isolation" ON "crew".%I AS PERMISSIVE FOR ALL TO PUBLIC '
      || 'USING ("org_id" = (SELECT NULLIF(current_setting(''crew.org_id'', true), '''')::uuid)) '
      || 'WITH CHECK ("org_id" = (SELECT NULLIF(current_setting(''crew.org_id'', true), '''')::uuid))',
      t
    );
  END LOOP;
END $$;
--> statement-breakpoint
-- Grants for crew_app, in case the default privileges of 0000 were made by another login.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'crew_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "crew"."week_approvals", "crew"."payroll_exports" TO crew_app;
    GRANT EXECUTE ON FUNCTION "crew"."week_is_approved"(uuid, uuid, date), "crew"."rule_touches_approved"(uuid, uuid, date) TO crew_app;
  END IF;
EXCEPTION
  WHEN insufficient_privilege THEN
    RAISE NOTICE 'crew 0005: skipped the crew_app grants (not allowed for %).', current_user;
END $$;
