-- KitStak Crew, Phase 2: the schedule (docs/crew/SPEC.md 5.3 and 12 Phase 2).
-- Hand written (never drizzle-kit push); mirrored for types in apps/crew/src/server/db/schema/schedule.ts.
--
-- Tables: shift_templates, schedule_weeks, shifts, shift_assignments, shift_requests. Same house rules
-- as 0000: org scoped rows, UNIQUE (org_id, id), composite FKs to crew parents, user columns
-- ON DELETE SET NULL, row level security with the crew_org_isolation policy. crew_app gets its grants
-- through the default privileges of 0000.
--
-- Additions beyond the 5.3 column list, each needed by Phase 2:
--   * `is_sample` on the five tables and on crew.sites and crew.areas, so "Clear sample data" removes
--     exactly what "Load sample data" made (SPEC 10).
--   * `shifts.week_start` with a FK to the week row, so every shift belongs to exactly one site week.
--   * `schedule_weeks.published_snapshot`: per person, a hash of the shifts that were last sent, so a
--     publish notifies only the people whose shifts changed and a repeat publish notifies nobody.
--   * `shift_requests.decision_note` for the note a supervisor adds when they decide.
--   * the FK from `sites.default_template_id` that 0000 left out until templates existed.
--
-- None of these tables has an append only trigger, so the user columns may go to null freely when
-- a person is deleted (the 0001 rule does not apply here).
--
-- Safe to run again: every statement checks before it adds.
CREATE TABLE IF NOT EXISTS "crew"."shift_templates" (
  "id"                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id"               uuid NOT NULL REFERENCES "core"."organization"("id") ON DELETE CASCADE,
  "site_id"              uuid NOT NULL,
  "area_id"              uuid,
  "code"                 text NOT NULL CHECK (length(btrim("code")) > 0),
  "name"                 text NOT NULL CHECK (length(btrim("name")) > 0),
  "start_time"           time NOT NULL,
  "end_time"             time NOT NULL,
  "unpaid_break_minutes" smallint NOT NULL DEFAULT 30 CHECK ("unpaid_break_minutes" BETWEEN 0 AND 240),
  "paid_break_minutes"   smallint NOT NULL DEFAULT 0 CHECK ("paid_break_minutes" BETWEEN 0 AND 240),
  "weekdays"             smallint[] NOT NULL DEFAULT '{1,2,3,4,5}' CHECK ("weekdays" <@ ARRAY[0,1,2,3,4,5,6]::smallint[] AND cardinality("weekdays") BETWEEN 1 AND 7),
  "default_headcount"    smallint NOT NULL DEFAULT 1 CHECK ("default_headcount" BETWEEN 1 AND 200),
  "color"                text,
  "is_sample"            boolean NOT NULL DEFAULT false,
  "archived_at"          timestamptz,
  "deleted_at"           timestamptz,
  "created_by"           uuid REFERENCES "core"."user"("id") ON DELETE SET NULL,
  "updated_by"           uuid REFERENCES "core"."user"("id") ON DELETE SET NULL,
  "created_at"           timestamptz NOT NULL DEFAULT now(),
  "updated_at"           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "shift_templates_org_id_id_key" UNIQUE ("org_id", "id"),
  CONSTRAINT "shift_templates_start_not_end" CHECK ("start_time" <> "end_time")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crew"."schedule_weeks" (
  "id"                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id"                uuid NOT NULL REFERENCES "core"."organization"("id") ON DELETE CASCADE,
  "site_id"               uuid NOT NULL,
  "week_start"            date NOT NULL,
  "status"                text NOT NULL DEFAULT 'draft' CHECK ("status" IN ('draft', 'published')),
  "published_at"          timestamptz,
  "published_by"          uuid REFERENCES "core"."user"("id") ON DELETE SET NULL,
  "publish_count"         int NOT NULL DEFAULT 0 CHECK ("publish_count" >= 0),
  "changed_since_publish" boolean NOT NULL DEFAULT false,
  "published_snapshot"    jsonb NOT NULL DEFAULT '{}'::jsonb,
  "is_sample"             boolean NOT NULL DEFAULT false,
  "version"               int NOT NULL DEFAULT 1,
  "created_at"            timestamptz NOT NULL DEFAULT now(),
  "updated_at"            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "schedule_weeks_org_id_id_key" UNIQUE ("org_id", "id"),
  CONSTRAINT "schedule_weeks_site_week_key" UNIQUE ("org_id", "site_id", "week_start"),
  CONSTRAINT "schedule_weeks_published_has_count" CHECK ("status" = 'draft' OR "publish_count" > 0)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crew"."shifts" (
  "id"                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id"               uuid NOT NULL REFERENCES "core"."organization"("id") ON DELETE CASCADE,
  "site_id"              uuid NOT NULL,
  "week_start"           date NOT NULL,
  "area_id"              uuid,
  "template_id"          uuid,
  "work_date"            date NOT NULL,
  "start_at"             timestamptz NOT NULL,
  "end_at"               timestamptz NOT NULL,
  "unpaid_break_minutes" smallint NOT NULL CHECK ("unpaid_break_minutes" BETWEEN 0 AND 240),
  "headcount"            smallint NOT NULL DEFAULT 1 CHECK ("headcount" BETWEEN 1 AND 200),
  "lead_person_id"       uuid,
  "status"               text NOT NULL DEFAULT 'active' CHECK ("status" IN ('active', 'cancelled')),
  "note"                 text,
  "is_sample"            boolean NOT NULL DEFAULT false,
  "version"              int NOT NULL DEFAULT 1,
  "deleted_at"           timestamptz,
  "created_by"           uuid REFERENCES "core"."user"("id") ON DELETE SET NULL,
  "updated_by"           uuid REFERENCES "core"."user"("id") ON DELETE SET NULL,
  "created_at"           timestamptz NOT NULL DEFAULT now(),
  "updated_at"           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "shifts_org_id_id_key" UNIQUE ("org_id", "id"),
  CONSTRAINT "shifts_end_after_start" CHECK ("end_at" > "start_at" AND "end_at" - "start_at" <= interval '24 hours'),
  CONSTRAINT "shifts_date_in_week" CHECK ("work_date" >= "week_start" AND "work_date" < "week_start" + 7)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crew"."shift_assignments" (
  "id"              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id"          uuid NOT NULL REFERENCES "core"."organization"("id") ON DELETE CASCADE,
  "shift_id"        uuid NOT NULL,
  "person_id"       uuid NOT NULL,
  "assigned_by"     uuid REFERENCES "core"."user"("id") ON DELETE SET NULL,
  "override_reason" text CHECK ("override_reason" IS NULL OR length(btrim("override_reason")) >= 3),
  "warnings"        jsonb NOT NULL DEFAULT '[]'::jsonb,
  "is_sample"       boolean NOT NULL DEFAULT false,
  "deleted_at"      timestamptz,
  "created_at"      timestamptz NOT NULL DEFAULT now(),
  "updated_at"      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "shift_assignments_org_id_id_key" UNIQUE ("org_id", "id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crew"."shift_requests" (
  "id"             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id"         uuid NOT NULL REFERENCES "core"."organization"("id") ON DELETE CASCADE,
  "kind"           text NOT NULL CHECK ("kind" IN ('pickup', 'swap', 'drop')),
  "shift_id"       uuid NOT NULL,
  "from_person_id" uuid,
  "to_person_id"   uuid,
  "to_shift_id"    uuid,
  "status"         text NOT NULL DEFAULT 'pending' CHECK ("status" IN ('pending', 'approved', 'declined', 'cancelled', 'expired')),
  "requested_by"   uuid REFERENCES "core"."user"("id") ON DELETE SET NULL,
  "decided_by"     uuid REFERENCES "core"."user"("id") ON DELETE SET NULL,
  "decided_at"     timestamptz,
  "note"           text,
  "decision_note"  text,
  "is_sample"      boolean NOT NULL DEFAULT false,
  "created_at"     timestamptz NOT NULL DEFAULT now(),
  "updated_at"     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "shift_requests_org_id_id_key" UNIQUE ("org_id", "id"),
  -- pickup: someone takes an open slot. drop: someone gives theirs back. swap: two people trade shifts.
  CONSTRAINT "shift_requests_shape" CHECK (
    ("kind" = 'pickup' AND "to_person_id" IS NOT NULL AND "from_person_id" IS NULL AND "to_shift_id" IS NULL)
    OR ("kind" = 'drop' AND "from_person_id" IS NOT NULL AND "to_person_id" IS NULL AND "to_shift_id" IS NULL)
    OR ("kind" = 'swap' AND "from_person_id" IS NOT NULL AND "to_person_id" IS NOT NULL AND "to_shift_id" IS NOT NULL
        AND "from_person_id" <> "to_person_id" AND "to_shift_id" <> "shift_id")
  ),
  CONSTRAINT "shift_requests_decided" CHECK ("status" IN ('pending', 'cancelled', 'expired') OR "decided_at" IS NOT NULL)
);
--> statement-breakpoint
-- Sample flags on the setup rows the in app sample data makes (SPEC 10).
ALTER TABLE "crew"."sites" ADD COLUMN IF NOT EXISTS "is_sample" boolean NOT NULL DEFAULT false;
--> statement-breakpoint
ALTER TABLE "crew"."areas" ADD COLUMN IF NOT EXISTS "is_sample" boolean NOT NULL DEFAULT false;
--> statement-breakpoint
-- Composite foreign keys: child(org_id, column) references parent(org_id, id). 'c' cascades.
DO $$
DECLARE
  fk text[];
  fks text[][] := ARRAY[
    ['shift_templates', 'site_id', 'sites', 'n'], ['shift_templates', 'area_id', 'areas', 'n'],
    ['schedule_weeks', 'site_id', 'sites', 'n'],
    ['shifts', 'site_id', 'sites', 'n'], ['shifts', 'area_id', 'areas', 'n'], ['shifts', 'template_id', 'shift_templates', 'n'],
    ['shifts', 'lead_person_id', 'people', 'n'],
    ['shift_assignments', 'shift_id', 'shifts', 'n'], ['shift_assignments', 'person_id', 'people', 'n'],
    ['shift_requests', 'shift_id', 'shifts', 'n'], ['shift_requests', 'to_shift_id', 'shifts', 'n'],
    ['shift_requests', 'from_person_id', 'people', 'n'], ['shift_requests', 'to_person_id', 'people', 'n'],
    ['sites', 'default_template_id', 'shift_templates', 'n']
  ];
BEGIN
  FOREACH fk SLICE 1 IN ARRAY fks LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = fk[1] || '_' || fk[2] || '_fkey' AND connamespace = 'crew'::regnamespace) THEN
      EXECUTE format('ALTER TABLE "crew".%I ADD CONSTRAINT %I FOREIGN KEY ("org_id", %I) REFERENCES "crew".%I ("org_id", "id")%s',
        fk[1], fk[1] || '_' || fk[2] || '_fkey', fk[2], fk[3], CASE WHEN fk[4] = 'c' THEN ' ON DELETE CASCADE' ELSE '' END);
    END IF;
  END LOOP;
  -- Every shift sits in its site week row.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'shifts_week_fkey' AND connamespace = 'crew'::regnamespace) THEN
    ALTER TABLE "crew"."shifts" ADD CONSTRAINT "shifts_week_fkey" FOREIGN KEY ("org_id", "site_id", "week_start")
      REFERENCES "crew"."schedule_weeks" ("org_id", "site_id", "week_start");
  END IF;
END $$;
--> statement-breakpoint
-- Unique keys and indexes ----------------------------------------------------------------------
CREATE UNIQUE INDEX IF NOT EXISTS "shift_templates_code_key" ON "crew"."shift_templates" ("org_id", "site_id", lower("code")) WHERE "deleted_at" IS NULL;
CREATE INDEX IF NOT EXISTS "shift_templates_site_idx" ON "crew"."shift_templates" ("org_id", "site_id");
CREATE INDEX IF NOT EXISTS "schedule_weeks_status_idx" ON "crew"."schedule_weeks" ("org_id", "status");
CREATE INDEX IF NOT EXISTS "shifts_site_date_idx" ON "crew"."shifts" ("org_id", "site_id", "work_date");
CREATE INDEX IF NOT EXISTS "shifts_template_date_idx" ON "crew"."shifts" ("org_id", "template_id", "work_date");
CREATE INDEX IF NOT EXISTS "shifts_week_idx" ON "crew"."shifts" ("org_id", "site_id", "week_start");
CREATE UNIQUE INDEX IF NOT EXISTS "shift_assignments_live_key" ON "crew"."shift_assignments" ("org_id", "shift_id", "person_id") WHERE "deleted_at" IS NULL;
CREATE INDEX IF NOT EXISTS "shift_assignments_person_idx" ON "crew"."shift_assignments" ("org_id", "person_id") WHERE "deleted_at" IS NULL;
CREATE INDEX IF NOT EXISTS "shift_assignments_shift_idx" ON "crew"."shift_assignments" ("org_id", "shift_id");
CREATE INDEX IF NOT EXISTS "shift_requests_status_idx" ON "crew"."shift_requests" ("org_id", "status");
CREATE INDEX IF NOT EXISTS "shift_requests_shift_idx" ON "crew"."shift_requests" ("org_id", "shift_id");
-- One pending request per kind, shift and person.
CREATE UNIQUE INDEX IF NOT EXISTS "shift_requests_pending_key" ON "crew"."shift_requests" ("org_id", "kind", "shift_id", COALESCE("from_person_id", "to_person_id")) WHERE "status" = 'pending';
CREATE INDEX IF NOT EXISTS "sites_sample_idx" ON "crew"."sites" ("org_id") WHERE "is_sample";
CREATE INDEX IF NOT EXISTS "people_sample_idx" ON "crew"."people" ("org_id") WHERE "is_sample";
--> statement-breakpoint
-- Row level security: the 0000 policy on each new table.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['shift_templates', 'schedule_weeks', 'shifts', 'shift_assignments', 'shift_requests'] LOOP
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
    GRANT SELECT, INSERT, UPDATE, DELETE ON "crew"."shift_templates", "crew"."schedule_weeks", "crew"."shifts", "crew"."shift_assignments", "crew"."shift_requests" TO crew_app;
  END IF;
EXCEPTION
  WHEN insufficient_privilege THEN
    RAISE NOTICE 'crew 0002: skipped the crew_app grants (not allowed for %).', current_user;
END $$;
