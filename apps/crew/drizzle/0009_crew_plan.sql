-- KitStak Crew, Phase 7: the labor plan (docs/crew/SPEC.md 4.9, 5.7, 12 Phase 7).
-- Hand written (never drizzle-kit push); mirrored for types in apps/crew/src/server/db/schema/plan.ts.
--
-- Tables: plan_paces, plan_inputs, plan_days, plan_snapshots, plan_signals. Same house rules as 0000:
-- org scoped rows, UNIQUE (org_id, id) where a row has its own id, composite FKs to crew parents, user
-- columns ON DELETE SET NULL, row level security with the crew_org_isolation policy, grants to crew_app.
--
-- Beyond the 5.7 column list:
--   * `plan_paces`: `note`, `is_sample`, `created_by`, `updated_by`, `version`, `deleted_at`. One live pace per
--     site (or all sites), activity and date. A pace dated later replaces an earlier one from that day on.
--   * `plan_inputs`: `unit_label` (kits, cartons, lines), `note`, `version`, and `activity` defaults to `other`.
--     `pulse_job_id`, `pm_build_id` and `wms_ref` point into sibling schemas and have no FK.
--   * `plan_days`: `updated_by`, `created_at`, `updated_at`. Primary key (org_id, site_id, work_date), no id.
--   * `plan_snapshots`: `shift_hours`, `actual_filled_at`. `people_needed` is null when the site has no default
--     shift template. Taken once a day per site by the day rollover; the actual worked hours are filled when
--     the rollover works that day.
--   * `plan_signals`: `source` columns (a signal can be typed by a supervisor before CRM is connected), `version`.
--   * `labor_classes.wage_cents`: the class's typed hourly wage, used only for the temp cost estimate when Pulse is
--     absent ("wage only, not the real cost"). Read and written with pay rights only.
--   * `settings.plan_temp_class_id`: the labor class the plan prices temps at (composite FK, goes to null when the
--     class is purged).
--
-- Delete order for tests and seeds: nothing special. Every plan table cascades from the org and from its site.
--
-- Safe to run again: every statement checks before it adds.
CREATE TABLE IF NOT EXISTS "crew"."plan_paces" (
  "id"                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id"               uuid NOT NULL REFERENCES "core"."organization"("id") ON DELETE CASCADE,
  "site_id"              uuid,
  "activity"             text NOT NULL CHECK ("activity" IN ('kit_build', 'receiving', 'pick_pack', 'other')),
  "unit_label"           text NOT NULL DEFAULT 'units' CHECK (length(btrim("unit_label")) BETWEEN 1 AND 30),
  "units_per_labor_hour" numeric(12,3) NOT NULL CHECK ("units_per_labor_hour" > 0),
  "effective_from"       date NOT NULL,
  "note"                 text CHECK ("note" IS NULL OR length("note") <= 500),
  "is_sample"            boolean NOT NULL DEFAULT false,
  "created_by"           uuid REFERENCES "core"."user"("id") ON DELETE SET NULL,
  "updated_by"           uuid REFERENCES "core"."user"("id") ON DELETE SET NULL,
  "version"              int NOT NULL DEFAULT 1,
  "deleted_at"           timestamptz,
  "created_at"           timestamptz NOT NULL DEFAULT now(),
  "updated_at"           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "plan_paces_org_id_id_key" UNIQUE ("org_id", "id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crew"."plan_inputs" (
  "id"                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id"               uuid NOT NULL REFERENCES "core"."organization"("id") ON DELETE CASCADE,
  "site_id"              uuid NOT NULL,
  "work_date"            date NOT NULL,
  "label"                text NOT NULL CHECK (length(btrim("label")) BETWEEN 1 AND 120),
  "activity"             text NOT NULL DEFAULT 'other' CHECK ("activity" IN ('kit_build', 'receiving', 'pick_pack', 'other')),
  "unit_label"           text CHECK ("unit_label" IS NULL OR length(btrim("unit_label")) BETWEEN 1 AND 30),
  "units"                numeric(14,3) NOT NULL CHECK ("units" >= 0),
  "units_per_labor_hour" numeric(12,3) CHECK ("units_per_labor_hour" IS NULL OR "units_per_labor_hour" > 0),
  "setup_hours"          numeric(10,2) NOT NULL DEFAULT 0 CHECK ("setup_hours" >= 0),
  "pulse_job_id"         uuid,
  "pm_build_id"          uuid,
  "wms_ref"              text,
  "locked_fields"        text[] NOT NULL DEFAULT '{}',
  "note"                 text CHECK ("note" IS NULL OR length("note") <= 500),
  "source"               text NOT NULL DEFAULT 'manual' CHECK ("source" IN ('manual', 'csv', 'kiosk', 'phone', 'agency_link', 'pulse', 'projects', 'wms', 'crm', 'system', 'sample')),
  "source_ref"           text,
  "import_batch_id"      uuid,
  "is_sample"            boolean NOT NULL DEFAULT false,
  "created_by"           uuid REFERENCES "core"."user"("id") ON DELETE SET NULL,
  "updated_by"           uuid REFERENCES "core"."user"("id") ON DELETE SET NULL,
  "version"              int NOT NULL DEFAULT 1,
  "deleted_at"           timestamptz,
  "created_at"           timestamptz NOT NULL DEFAULT now(),
  "updated_at"           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "plan_inputs_org_id_id_key" UNIQUE ("org_id", "id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crew"."plan_days" (
  "org_id"         uuid NOT NULL REFERENCES "core"."organization"("id") ON DELETE CASCADE,
  "site_id"        uuid NOT NULL,
  "work_date"      date NOT NULL,
  "indirect_hours" numeric(10,2) CHECK ("indirect_hours" IS NULL OR "indirect_hours" >= 0),
  "note"           text CHECK ("note" IS NULL OR length("note") <= 500),
  "updated_by"     uuid REFERENCES "core"."user"("id") ON DELETE SET NULL,
  "created_at"     timestamptz NOT NULL DEFAULT now(),
  "updated_at"     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "plan_days_pkey" PRIMARY KEY ("org_id", "site_id", "work_date")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crew"."plan_snapshots" (
  "id"                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id"              uuid NOT NULL REFERENCES "core"."organization"("id") ON DELETE CASCADE,
  "site_id"             uuid NOT NULL,
  "work_date"           date NOT NULL,
  "taken_at"            timestamptz NOT NULL DEFAULT now(),
  "hours_needed"        numeric(10,2) NOT NULL CHECK ("hours_needed" >= 0),
  "shift_hours"         numeric(6,2),
  "people_needed"       int CHECK ("people_needed" IS NULL OR "people_needed" >= 0),
  "people_scheduled"    int NOT NULL DEFAULT 0 CHECK ("people_scheduled" >= 0),
  "inputs"              jsonb NOT NULL DEFAULT '[]',
  "actual_worked_hours" numeric(10,2) CHECK ("actual_worked_hours" IS NULL OR "actual_worked_hours" >= 0),
  "actual_filled_at"    timestamptz,
  "created_at"          timestamptz NOT NULL DEFAULT now(),
  "updated_at"          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "plan_snapshots_org_id_id_key" UNIQUE ("org_id", "id"),
  CONSTRAINT "plan_snapshots_day_key" UNIQUE ("org_id", "site_id", "work_date")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crew"."plan_signals" (
  "id"               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id"           uuid NOT NULL REFERENCES "core"."organization"("id") ON DELETE CASCADE,
  "crm_deal_item_id" uuid,
  "title"            text NOT NULL CHECK (length(btrim("title")) BETWEEN 1 AND 160),
  "start_date"       date NOT NULL,
  "people_per_day"   numeric(6,2) CHECK ("people_per_day" IS NULL OR "people_per_day" >= 0),
  "site_id"          uuid,
  "note"             text CHECK ("note" IS NULL OR length("note") <= 500),
  "source"           text NOT NULL DEFAULT 'manual' CHECK ("source" IN ('manual', 'csv', 'kiosk', 'phone', 'agency_link', 'pulse', 'projects', 'wms', 'crm', 'system', 'sample')),
  "source_ref"       text,
  "import_batch_id"  uuid,
  "is_sample"        boolean NOT NULL DEFAULT false,
  "created_by"       uuid REFERENCES "core"."user"("id") ON DELETE SET NULL,
  "updated_by"       uuid REFERENCES "core"."user"("id") ON DELETE SET NULL,
  "version"          int NOT NULL DEFAULT 1,
  "deleted_at"       timestamptz,
  "created_at"       timestamptz NOT NULL DEFAULT now(),
  "updated_at"       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "plan_signals_org_id_id_key" UNIQUE ("org_id", "id")
);
--> statement-breakpoint
ALTER TABLE "crew"."labor_classes" ADD COLUMN IF NOT EXISTS "wage_cents" int;
--> statement-breakpoint
ALTER TABLE "crew"."settings" ADD COLUMN IF NOT EXISTS "plan_temp_class_id" uuid;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'labor_classes_wage_cents_check' AND connamespace = 'crew'::regnamespace) THEN
    ALTER TABLE "crew"."labor_classes" ADD CONSTRAINT "labor_classes_wage_cents_check" CHECK ("wage_cents" IS NULL OR "wage_cents" BETWEEN 0 AND 1000000);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'settings_plan_temp_class_id_fkey' AND connamespace = 'crew'::regnamespace) THEN
    ALTER TABLE "crew"."settings" ADD CONSTRAINT "settings_plan_temp_class_id_fkey" FOREIGN KEY ("org_id", "plan_temp_class_id") REFERENCES "crew"."labor_classes" ("org_id", "id") ON DELETE SET NULL ("plan_temp_class_id");
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'plan_paces_site_id_fkey' AND connamespace = 'crew'::regnamespace) THEN
    ALTER TABLE "crew"."plan_paces" ADD CONSTRAINT "plan_paces_site_id_fkey" FOREIGN KEY ("org_id", "site_id") REFERENCES "crew"."sites" ("org_id", "id") ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'plan_inputs_site_id_fkey' AND connamespace = 'crew'::regnamespace) THEN
    ALTER TABLE "crew"."plan_inputs" ADD CONSTRAINT "plan_inputs_site_id_fkey" FOREIGN KEY ("org_id", "site_id") REFERENCES "crew"."sites" ("org_id", "id") ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'plan_days_site_id_fkey' AND connamespace = 'crew'::regnamespace) THEN
    ALTER TABLE "crew"."plan_days" ADD CONSTRAINT "plan_days_site_id_fkey" FOREIGN KEY ("org_id", "site_id") REFERENCES "crew"."sites" ("org_id", "id") ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'plan_snapshots_site_id_fkey' AND connamespace = 'crew'::regnamespace) THEN
    ALTER TABLE "crew"."plan_snapshots" ADD CONSTRAINT "plan_snapshots_site_id_fkey" FOREIGN KEY ("org_id", "site_id") REFERENCES "crew"."sites" ("org_id", "id") ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'plan_signals_site_id_fkey' AND connamespace = 'crew'::regnamespace) THEN
    ALTER TABLE "crew"."plan_signals" ADD CONSTRAINT "plan_signals_site_id_fkey" FOREIGN KEY ("org_id", "site_id") REFERENCES "crew"."sites" ("org_id", "id") ON DELETE SET NULL ("site_id");
  END IF;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "plan_paces_live_key" ON "crew"."plan_paces" ("org_id", COALESCE("site_id", '00000000-0000-0000-0000-000000000000'::uuid), "activity", "effective_from") WHERE "deleted_at" IS NULL;
CREATE INDEX IF NOT EXISTS "plan_inputs_day_idx" ON "crew"."plan_inputs" ("org_id", "site_id", "work_date") WHERE "deleted_at" IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "plan_inputs_source_ref_key" ON "crew"."plan_inputs" ("org_id", "source", "source_ref") WHERE "source_ref" IS NOT NULL AND "deleted_at" IS NULL;
CREATE INDEX IF NOT EXISTS "plan_snapshots_site_idx" ON "crew"."plan_snapshots" ("org_id", "site_id", "work_date");
CREATE UNIQUE INDEX IF NOT EXISTS "plan_signals_deal_key" ON "crew"."plan_signals" ("org_id", "crm_deal_item_id") WHERE "crm_deal_item_id" IS NOT NULL AND "deleted_at" IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "plan_signals_source_ref_key" ON "crew"."plan_signals" ("org_id", "source", "source_ref") WHERE "source_ref" IS NOT NULL AND "deleted_at" IS NULL;
CREATE INDEX IF NOT EXISTS "plan_signals_start_idx" ON "crew"."plan_signals" ("org_id", "start_date") WHERE "deleted_at" IS NULL;
--> statement-breakpoint
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['plan_paces', 'plan_inputs', 'plan_days', 'plan_snapshots', 'plan_signals'] LOOP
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
    GRANT SELECT, INSERT, UPDATE, DELETE ON "crew"."plan_paces", "crew"."plan_inputs", "crew"."plan_days", "crew"."plan_snapshots", "crew"."plan_signals" TO crew_app;
  END IF;
EXCEPTION
  WHEN insufficient_privilege THEN
    RAISE NOTICE 'crew 0008: skipped the crew_app grants (not allowed for %).', current_user;
END $$;
