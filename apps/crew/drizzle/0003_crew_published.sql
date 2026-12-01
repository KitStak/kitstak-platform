-- KitStak Crew 0003: what people were sent, and the coworker's answer to a swap (owner decisions
-- of 2026-12-01, docs/crew/SPEC.md 5.3).
--
--   * published_shifts and published_assignments: the copy of a site week as it was last sent. A
--     publish (and Send changes) replaces it. Leads, viewers and My work read it, so an edit to a
--     published week stays with the people who build the schedule until it is sent. An approved
--     pickup, swap or drop changes the copy too, because the decision itself is told to the person.
--   * schedule_weeks.published_snapshot goes: the copy now says who was sent what.
--   * shift_requests.peer_answer: a swap may be approved only after the coworker agreed. Swaps that
--     were approved before this rule read 'not_asked'.
--
-- Weeks that are already published get a copy of their shifts as they stand, so edits that were not
-- sent before this migration show at once and nobody is told (Crew is not deployed, so no real week is
-- affected). Safe to run again: the copy is filled only for weeks that have none.
CREATE TABLE IF NOT EXISTS "crew"."published_shifts" (
  "id"                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id"               uuid NOT NULL REFERENCES "core"."organization"("id") ON DELETE CASCADE,
  "shift_id"             uuid NOT NULL,
  "site_id"              uuid NOT NULL,
  "week_start"           date NOT NULL,
  "area_id"              uuid,
  "template_id"          uuid,
  "work_date"            date NOT NULL,
  "start_at"             timestamptz NOT NULL,
  "end_at"               timestamptz NOT NULL,
  "unpaid_break_minutes" smallint NOT NULL,
  "headcount"            smallint NOT NULL,
  "lead_person_id"       uuid,
  "status"               text NOT NULL CHECK ("status" IN ('active', 'cancelled')),
  "created_at"           timestamptz NOT NULL DEFAULT now(),
  "updated_at"           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "published_shifts_org_id_id_key" UNIQUE ("org_id", "id"),
  CONSTRAINT "published_shifts_shift_key" UNIQUE ("org_id", "shift_id"),
  CONSTRAINT "published_shifts_shift_fkey" FOREIGN KEY ("org_id", "shift_id") REFERENCES "crew"."shifts" ("org_id", "id") ON DELETE CASCADE,
  CONSTRAINT "published_shifts_week_fkey" FOREIGN KEY ("org_id", "site_id", "week_start") REFERENCES "crew"."schedule_weeks" ("org_id", "site_id", "week_start") ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crew"."published_assignments" (
  "id"         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id"     uuid NOT NULL REFERENCES "core"."organization"("id") ON DELETE CASCADE,
  "shift_id"   uuid NOT NULL,
  "person_id"  uuid NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "published_assignments_org_id_id_key" UNIQUE ("org_id", "id"),
  CONSTRAINT "published_assignments_key" UNIQUE ("org_id", "shift_id", "person_id"),
  CONSTRAINT "published_assignments_shift_fkey" FOREIGN KEY ("org_id", "shift_id") REFERENCES "crew"."published_shifts" ("org_id", "shift_id") ON DELETE CASCADE,
  CONSTRAINT "published_assignments_person_fkey" FOREIGN KEY ("org_id", "person_id") REFERENCES "crew"."people" ("org_id", "id") ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "published_shifts_week_idx" ON "crew"."published_shifts" ("org_id", "site_id", "week_start");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "published_shifts_site_date_idx" ON "crew"."published_shifts" ("org_id", "site_id", "work_date");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "published_assignments_person_idx" ON "crew"."published_assignments" ("org_id", "person_id");
--> statement-breakpoint
-- The copy of weeks published before this migration.
INSERT INTO "crew"."published_shifts" ("org_id", "shift_id", "site_id", "week_start", "area_id", "template_id", "work_date", "start_at", "end_at", "unpaid_break_minutes", "headcount", "lead_person_id", "status")
SELECT s."org_id", s."id", s."site_id", s."week_start", s."area_id", s."template_id", s."work_date", s."start_at", s."end_at", s."unpaid_break_minutes", s."headcount", s."lead_person_id", s."status"
  FROM "crew"."shifts" s
  JOIN "crew"."schedule_weeks" w ON w."org_id" = s."org_id" AND w."site_id" = s."site_id" AND w."week_start" = s."week_start" AND w."status" = 'published'
 WHERE s."deleted_at" IS NULL
   AND NOT EXISTS (SELECT 1 FROM "crew"."published_shifts" p WHERE p."org_id" = w."org_id" AND p."site_id" = w."site_id" AND p."week_start" = w."week_start");
--> statement-breakpoint
INSERT INTO "crew"."published_assignments" ("org_id", "shift_id", "person_id")
SELECT a."org_id", a."shift_id", a."person_id"
  FROM "crew"."shift_assignments" a
  JOIN "crew"."published_shifts" p ON p."org_id" = a."org_id" AND p."shift_id" = a."shift_id"
 WHERE a."deleted_at" IS NULL
   AND NOT EXISTS (SELECT 1 FROM "crew"."published_assignments" x WHERE x."org_id" = a."org_id" AND x."shift_id" = a."shift_id")
ON CONFLICT DO NOTHING;
--> statement-breakpoint
ALTER TABLE "crew"."schedule_weeks" DROP COLUMN IF EXISTS "published_snapshot";
--> statement-breakpoint
ALTER TABLE "crew"."shift_requests" ADD COLUMN IF NOT EXISTS "peer_answer" text CHECK ("peer_answer" IN ('agreed', 'declined', 'not_asked'));
--> statement-breakpoint
ALTER TABLE "crew"."shift_requests" ADD COLUMN IF NOT EXISTS "peer_answered_at" timestamptz;
--> statement-breakpoint
UPDATE "crew"."shift_requests" SET "peer_answer" = 'not_asked' WHERE "kind" = 'swap' AND "status" = 'approved' AND "peer_answer" IS NULL;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'shift_requests_swap_agreed' AND connamespace = 'crew'::regnamespace) THEN
    ALTER TABLE "crew"."shift_requests" ADD CONSTRAINT "shift_requests_swap_agreed"
      CHECK ("kind" <> 'swap' OR "status" <> 'approved' OR COALESCE("peer_answer", '') IN ('agreed', 'not_asked'));
  END IF;
END $$;
--> statement-breakpoint
-- Row level security: the 0000 policy on each new table.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['published_shifts', 'published_assignments'] LOOP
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
    GRANT SELECT, INSERT, UPDATE, DELETE ON "crew"."published_shifts", "crew"."published_assignments" TO crew_app;
  END IF;
EXCEPTION
  WHEN insufficient_privilege THEN
    RAISE NOTICE 'crew 0003: skipped the crew_app grants (not allowed for %).', current_user;
END $$;
