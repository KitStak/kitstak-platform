-- Production lines and the day by day production plan (Production tab, Schedule).
--
-- pm.production_lines: each program can run several independent lines. A line has its own work
-- days (null uses the program calendar), its own days off and down days, a standard rate per hour,
-- its hours per day, planned daily downtime, the time a changeover between variants takes, and the
-- variants it can build (empty means every variant).
--
-- pm.builds.line_id: the line a build is assigned to.
--
-- pm.plan_revisions and pm.plan_days: the quantity planned for each build on each day. A save writes
-- a new revision. Rows of the days it changes are marked superseded_in that revision and new rows
-- are written; rows of past days are never changed. Revision 1 is the original plan, so planned
-- against actual can compare the original and the latest plan.
CREATE TABLE IF NOT EXISTS "pm"."production_lines" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id" uuid NOT NULL REFERENCES "core"."organization"("id") ON DELETE CASCADE,
  "program_id" uuid NOT NULL REFERENCES "pm"."projects"("id") ON DELETE CASCADE,
  "name" text NOT NULL,
  "working_days" smallint[],
  "days_off" date[] NOT NULL DEFAULT '{}',
  "down_ranges" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "rate_per_hour" numeric(14,3),
  "hours_per_day" numeric(5,2) NOT NULL DEFAULT 8,
  "downtime_minutes" integer NOT NULL DEFAULT 0,
  "changeover_minutes" integer NOT NULL DEFAULT 0,
  "variant_ids" uuid[] NOT NULL DEFAULT '{}',
  "position" integer NOT NULL DEFAULT 0,
  "status" text NOT NULL DEFAULT 'active',
  "version" integer NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "production_lines_name_check" CHECK (char_length("name") BETWEEN 1 AND 80 AND "name" = btrim("name")),
  CONSTRAINT "production_lines_working_days_check" CHECK ("working_days" IS NULL OR ("working_days" <@ '{0,1,2,3,4,5,6}'::smallint[] AND cardinality("working_days") BETWEEN 1 AND 7)),
  CONSTRAINT "production_lines_days_off_check" CHECK (cardinality("days_off") <= 366),
  CONSTRAINT "production_lines_down_ranges_check" CHECK (jsonb_typeof("down_ranges") = 'array' AND jsonb_array_length("down_ranges") <= 100),
  CONSTRAINT "production_lines_rate_check" CHECK ("rate_per_hour" IS NULL OR ("rate_per_hour" > 0 AND "rate_per_hour" < 10000000)),
  CONSTRAINT "production_lines_hours_check" CHECK ("hours_per_day" > 0 AND "hours_per_day" <= 24),
  CONSTRAINT "production_lines_downtime_check" CHECK ("downtime_minutes" BETWEEN 0 AND 1440),
  CONSTRAINT "production_lines_changeover_check" CHECK ("changeover_minutes" BETWEEN 0 AND 1440),
  CONSTRAINT "production_lines_variants_check" CHECK (cardinality("variant_ids") <= 500),
  CONSTRAINT "production_lines_status_check" CHECK ("status" IN ('active','retired'))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "production_lines_program_idx" ON "pm"."production_lines" ("org_id","program_id","position");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "production_lines_program_name_key" ON "pm"."production_lines" ("program_id", lower("name"))
  WHERE "status" = 'active';
--> statement-breakpoint
ALTER TABLE "pm"."production_lines" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "pm"."builds" ADD COLUMN IF NOT EXISTS "line_id" uuid REFERENCES "pm"."production_lines"("id") ON DELETE SET NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "builds_line_date_idx" ON "pm"."builds" ("line_id","build_date") WHERE "line_id" IS NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "pm"."plan_revisions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id" uuid NOT NULL REFERENCES "core"."organization"("id") ON DELETE CASCADE,
  "program_id" uuid NOT NULL REFERENCES "pm"."projects"("id") ON DELETE CASCADE,
  "number" integer NOT NULL,
  "note" text,
  "created_by" uuid REFERENCES "core"."user"("id") ON DELETE SET NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "plan_revisions_number_check" CHECK ("number" >= 1),
  CONSTRAINT "plan_revisions_note_check" CHECK ("note" IS NULL OR char_length("note") <= 200),
  CONSTRAINT "plan_revisions_program_number_key" UNIQUE ("program_id","number")
);
--> statement-breakpoint
ALTER TABLE "pm"."plan_revisions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "pm"."plan_days" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id" uuid NOT NULL REFERENCES "core"."organization"("id") ON DELETE CASCADE,
  "program_id" uuid NOT NULL REFERENCES "pm"."projects"("id") ON DELETE CASCADE,
  "build_id" uuid NOT NULL REFERENCES "pm"."builds"("task_id") ON DELETE CASCADE,
  "line_id" uuid REFERENCES "pm"."production_lines"("id") ON DELETE SET NULL,
  "day" date NOT NULL,
  "qty" numeric(14,3) NOT NULL,
  "source" text NOT NULL DEFAULT 'manual',
  "revision" integer NOT NULL,
  "superseded_in" integer,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "plan_days_qty_check" CHECK ("qty" >= 0 AND "qty" < 100000000),
  CONSTRAINT "plan_days_source_check" CHECK ("source" IN ('auto','manual','carry','split','move')),
  CONSTRAINT "plan_days_revision_check" CHECK ("revision" >= 1 AND ("superseded_in" IS NULL OR "superseded_in" > "revision"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "plan_days_current_key" ON "pm"."plan_days" ("build_id","day") WHERE "superseded_in" IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "plan_days_program_day_idx" ON "pm"."plan_days" ("org_id","program_id","day") INCLUDE ("qty","line_id") WHERE "superseded_in" IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "plan_days_program_revision_idx" ON "pm"."plan_days" ("org_id","program_id","revision");
--> statement-breakpoint
ALTER TABLE "pm"."plan_days" ENABLE ROW LEVEL SECURITY;
