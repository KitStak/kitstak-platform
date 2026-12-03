-- KitStak Crew, Phase 5: attendance and time off (docs/crew/SPEC.md 4.7, 4.8, 5.5, 12 Phase 5).
-- Hand written (never drizzle-kit push); mirrored for types in apps/crew/src/server/db/schema/attendance.ts.
--
-- Tables: attendance_events, time_off_types, time_off_requests, time_off_ledger. Same house rules as 0000:
-- org scoped rows, UNIQUE (org_id, id), composite FKs to crew parents, user columns ON DELETE SET NULL,
-- row level security with the crew_org_isolation policy, grants to crew_app.
--
-- Beyond the 5.5 column list:
--   * No new site column: `sites.last_rollover_date` (0000) is the last work date the day rollover finished for
--     the site. The cron (first tick after 03:00 site time) works the days after it up to yesterday; a punch,
--     fix, schedule or time off change on a day at or before it works that day again at once.
--   * `attendance_events`: `shift_start` and `shift_end` (what the shift was when the event was found, so the
--     page reads without the schedule), `excused_by`, `excused_at`, and void columns (`voided_at`, `voided_by`,
--     `void_reason`): a voided event stays on record and the rollover never makes it again. `deleted_at`
--     is set by the engine when an automatic event stops being true (a fix added the missing clock in).
--   * `time_off_types`: `position` (list order), `is_sample`, `version`.
--   * `time_off_requests`: `days jsonb` (each work day it covers and its minutes, worked out from the schedule
--     when asked and again when approved), `total_minutes`, `cleared_shifts` (how many shift slots approval
--     opened), `cancelled_by`, `cancelled_at`, `is_sample`.
--   * `time_off_ledger`: `import_ref` (one balance import file), `is_sample`.
--
-- Delete order for tests and seeds: ledger, requests, types, attendance events, then people (or let the
-- person FKs cascade: every table here cascades from crew.people, so purging a person takes their rows).
--
-- Safe to run again: every statement checks before it adds.
CREATE TABLE IF NOT EXISTS "crew"."attendance_events" (
  "id"            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id"        uuid NOT NULL REFERENCES "core"."organization"("id") ON DELETE CASCADE,
  "person_id"     uuid NOT NULL,
  "site_id"       uuid NOT NULL,
  "work_date"     date NOT NULL,
  "shift_id"      uuid,
  "shift_start"   timestamptz,
  "shift_end"     timestamptz,
  "kind"          text NOT NULL CHECK ("kind" IN ('late', 'early_out', 'no_call_no_show', 'called_out')),
  "minutes"       int CHECK ("minutes" IS NULL OR "minutes" BETWEEN 0 AND 1440),
  "source"        text NOT NULL DEFAULT 'auto' CHECK ("source" IN ('auto', 'manual')),
  "excused"       boolean NOT NULL DEFAULT false,
  "excuse_reason" text,
  "excused_by"    uuid REFERENCES "core"."user"("id") ON DELETE SET NULL,
  "excused_at"    timestamptz,
  "voided_at"     timestamptz,
  "voided_by"     uuid REFERENCES "core"."user"("id") ON DELETE SET NULL,
  "void_reason"   text,
  "note"          text CHECK ("note" IS NULL OR length("note") <= 500),
  "decided_by"    uuid REFERENCES "core"."user"("id") ON DELETE SET NULL,
  "created_by"    uuid REFERENCES "core"."user"("id") ON DELETE SET NULL,
  "is_sample"     boolean NOT NULL DEFAULT false,
  "version"       int NOT NULL DEFAULT 1,
  "deleted_at"    timestamptz,
  "created_at"    timestamptz NOT NULL DEFAULT now(),
  "updated_at"    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "attendance_events_org_id_id_key" UNIQUE ("org_id", "id"),
  CONSTRAINT "attendance_events_excuse_shape" CHECK (NOT "excused" OR ("excuse_reason" IS NOT NULL AND length(btrim("excuse_reason")) >= 3)),
  CONSTRAINT "attendance_events_void_shape" CHECK ("voided_at" IS NULL OR ("void_reason" IS NOT NULL AND length(btrim("void_reason")) >= 3)),
  CONSTRAINT "attendance_events_manual_kind" CHECK ("kind" <> 'called_out' OR "source" = 'manual')
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crew"."time_off_types" (
  "id"           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id"       uuid NOT NULL REFERENCES "core"."organization"("id") ON DELETE CASCADE,
  "code"         text NOT NULL CHECK ("code" ~ '^[A-Z][A-Z0-9_]{0,11}$'),
  "name"         text NOT NULL CHECK (length(btrim("name")) BETWEEN 1 AND 60),
  "paid"         boolean NOT NULL DEFAULT true,
  "uses_balance" boolean NOT NULL DEFAULT true,
  "color"        text,
  "position"     smallint NOT NULL DEFAULT 0,
  "is_sample"    boolean NOT NULL DEFAULT false,
  "version"      int NOT NULL DEFAULT 1,
  "deleted_at"   timestamptz,
  "created_at"   timestamptz NOT NULL DEFAULT now(),
  "updated_at"   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "time_off_types_org_id_id_key" UNIQUE ("org_id", "id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crew"."time_off_requests" (
  "id"              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id"          uuid NOT NULL REFERENCES "core"."organization"("id") ON DELETE CASCADE,
  "person_id"       uuid NOT NULL,
  "type_id"         uuid NOT NULL,
  "start_date"      date NOT NULL,
  "end_date"        date NOT NULL,
  "minutes_per_day" int CHECK ("minutes_per_day" IS NULL OR "minutes_per_day" BETWEEN 1 AND 1440),
  "status"          text NOT NULL DEFAULT 'pending' CHECK ("status" IN ('pending', 'approved', 'declined', 'cancelled')),
  "requested_by"    uuid REFERENCES "core"."user"("id") ON DELETE SET NULL,
  "decided_by"      uuid REFERENCES "core"."user"("id") ON DELETE SET NULL,
  "decided_at"      timestamptz,
  "reason"          text CHECK ("reason" IS NULL OR length("reason") <= 500),
  "decline_reason"  text CHECK ("decline_reason" IS NULL OR length("decline_reason") <= 500),
  "days"            jsonb NOT NULL DEFAULT '[]'::jsonb,
  "total_minutes"   int NOT NULL DEFAULT 0 CHECK ("total_minutes" >= 0),
  "cleared_shifts"  int NOT NULL DEFAULT 0 CHECK ("cleared_shifts" >= 0),
  "cancelled_by"    uuid REFERENCES "core"."user"("id") ON DELETE SET NULL,
  "cancelled_at"    timestamptz,
  "is_sample"       boolean NOT NULL DEFAULT false,
  "version"         int NOT NULL DEFAULT 1,
  "created_at"      timestamptz NOT NULL DEFAULT now(),
  "updated_at"      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "time_off_requests_org_id_id_key" UNIQUE ("org_id", "id"),
  CONSTRAINT "time_off_requests_order" CHECK ("end_date" >= "start_date"),
  CONSTRAINT "time_off_requests_span" CHECK ("end_date" - "start_date" <= 92),
  CONSTRAINT "time_off_requests_decline_shape" CHECK ("status" <> 'declined' OR "decline_reason" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crew"."time_off_ledger" (
  "id"          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id"      uuid NOT NULL REFERENCES "core"."organization"("id") ON DELETE CASCADE,
  "person_id"   uuid NOT NULL,
  "type_id"     uuid NOT NULL,
  "entry_date"  date NOT NULL,
  "minutes"     int NOT NULL CHECK ("minutes" BETWEEN -1000000 AND 1000000),
  "reason"      text NOT NULL CHECK ("reason" IN ('set', 'adjust', 'used', 'import')),
  "request_id"  uuid,
  "note"        text CHECK ("note" IS NULL OR length("note") <= 500),
  "import_ref"  uuid,
  "is_sample"   boolean NOT NULL DEFAULT false,
  "created_by"  uuid REFERENCES "core"."user"("id") ON DELETE SET NULL,
  "created_at"  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "time_off_ledger_org_id_id_key" UNIQUE ("org_id", "id"),
  CONSTRAINT "time_off_ledger_used_has_request" CHECK ("reason" <> 'used' OR "request_id" IS NOT NULL)
);
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'attendance_events_person_id_fkey' AND connamespace = 'crew'::regnamespace) THEN
    ALTER TABLE "crew"."attendance_events" ADD CONSTRAINT "attendance_events_person_id_fkey" FOREIGN KEY ("org_id", "person_id") REFERENCES "crew"."people" ("org_id", "id") ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'attendance_events_site_id_fkey' AND connamespace = 'crew'::regnamespace) THEN
    ALTER TABLE "crew"."attendance_events" ADD CONSTRAINT "attendance_events_site_id_fkey" FOREIGN KEY ("org_id", "site_id") REFERENCES "crew"."sites" ("org_id", "id") ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'time_off_requests_person_id_fkey' AND connamespace = 'crew'::regnamespace) THEN
    ALTER TABLE "crew"."time_off_requests" ADD CONSTRAINT "time_off_requests_person_id_fkey" FOREIGN KEY ("org_id", "person_id") REFERENCES "crew"."people" ("org_id", "id") ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'time_off_requests_type_id_fkey' AND connamespace = 'crew'::regnamespace) THEN
    ALTER TABLE "crew"."time_off_requests" ADD CONSTRAINT "time_off_requests_type_id_fkey" FOREIGN KEY ("org_id", "type_id") REFERENCES "crew"."time_off_types" ("org_id", "id") ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'time_off_ledger_person_id_fkey' AND connamespace = 'crew'::regnamespace) THEN
    ALTER TABLE "crew"."time_off_ledger" ADD CONSTRAINT "time_off_ledger_person_id_fkey" FOREIGN KEY ("org_id", "person_id") REFERENCES "crew"."people" ("org_id", "id") ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'time_off_ledger_type_id_fkey' AND connamespace = 'crew'::regnamespace) THEN
    ALTER TABLE "crew"."time_off_ledger" ADD CONSTRAINT "time_off_ledger_type_id_fkey" FOREIGN KEY ("org_id", "type_id") REFERENCES "crew"."time_off_types" ("org_id", "id") ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'time_off_ledger_request_id_fkey' AND connamespace = 'crew'::regnamespace) THEN
    ALTER TABLE "crew"."time_off_ledger" ADD CONSTRAINT "time_off_ledger_request_id_fkey" FOREIGN KEY ("org_id", "request_id") REFERENCES "crew"."time_off_requests" ("org_id", "id") ON DELETE CASCADE;
  END IF;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "attendance_events_live_key" ON "crew"."attendance_events" ("org_id", "person_id", "shift_id", "kind") WHERE "deleted_at" IS NULL;
CREATE INDEX IF NOT EXISTS "attendance_events_site_date_idx" ON "crew"."attendance_events" ("org_id", "site_id", "work_date");
CREATE INDEX IF NOT EXISTS "attendance_events_person_date_idx" ON "crew"."attendance_events" ("org_id", "person_id", "work_date");
CREATE UNIQUE INDEX IF NOT EXISTS "time_off_types_code_key" ON "crew"."time_off_types" ("org_id", lower("code")) WHERE "deleted_at" IS NULL;
CREATE INDEX IF NOT EXISTS "time_off_requests_person_idx" ON "crew"."time_off_requests" ("org_id", "person_id", "start_date");
CREATE INDEX IF NOT EXISTS "time_off_requests_status_idx" ON "crew"."time_off_requests" ("org_id", "status");
CREATE INDEX IF NOT EXISTS "time_off_ledger_person_idx" ON "crew"."time_off_ledger" ("org_id", "person_id", "type_id");
CREATE INDEX IF NOT EXISTS "time_off_ledger_request_idx" ON "crew"."time_off_ledger" ("org_id", "request_id") WHERE "request_id" IS NOT NULL;
--> statement-breakpoint
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['attendance_events', 'time_off_types', 'time_off_requests', 'time_off_ledger'] LOOP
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
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'crew_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "crew"."attendance_events", "crew"."time_off_types", "crew"."time_off_requests", "crew"."time_off_ledger" TO crew_app;
  END IF;
EXCEPTION
  WHEN insufficient_privilege THEN
    RAISE NOTICE 'crew 0006: skipped the crew_app grants (not allowed for %).', current_user;
END $$;
