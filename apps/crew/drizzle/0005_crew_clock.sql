-- KitStak Crew, Phase 3: kiosk and clock (docs/crew/SPEC.md 5.4 without approvals and exports, and 12 Phase 3).
-- Hand written (never drizzle-kit push); mirrored for types in apps/crew/src/server/db/schema/clock.ts.
--
-- Tables: kiosk_devices, punches, punch_edits, time_segments, time_days. Same house rules as 0000:
-- org scoped rows, UNIQUE (org_id, id), composite FKs to crew parents, user columns ON DELETE SET NULL,
-- row level security with the crew_org_isolation policy. week_approvals and payroll_exports come with
-- Phase 4 (0005), with the week lock trigger.
--
-- Beyond the 5.4 column list:
--   * `kiosk_devices.public_key` (SPKI, base64) and `private_key_enc` (the RSA OAEP private key,
--     sealed with AES-256-GCM under a key the server derives from its secret). Each tablet has its own
--     key pair, so a lost tablet's key is revoked with it and `key_version` goes up on a new key.
--   * `kiosk_devices.version` for the settings form.
--   * `punches.is_sample` so "Clear sample data" removes the sample punches.
--
-- Append only (SPEC 4.6): a punch is never changed. The trigger `punches_guard` (KC003) lets through
-- only: setting `superseded_at` and `superseded_by_edit_id` once (an edit replaced it), setting
-- `photo_id` once (the photo arrives after the punch, by client_ref), and the 0001 rule (a person
-- column going to null when that login is deleted). A DELETE goes through only for the purge
-- (`SET LOCAL crew.allow_purge = 'on'`) and the org cascade. `punch_edits_guard` (KC004) refuses every
-- update and delete with the same two exceptions.
--
-- Safe to run again: every statement checks before it adds.
CREATE TABLE IF NOT EXISTS "crew"."kiosk_devices" (
  "id"                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id"             uuid NOT NULL REFERENCES "core"."organization"("id") ON DELETE CASCADE,
  "site_id"            uuid NOT NULL,
  "name"               text NOT NULL CHECK (length(btrim("name")) BETWEEN 1 AND 80),
  "token_hash"         text NOT NULL,
  "token_prefix"       text NOT NULL,
  "identify_mode"      text NOT NULL DEFAULT 'number_pin' CHECK ("identify_mode" IN ('badge', 'number_pin', 'badge_pin')),
  "photo_on_punch"     boolean NOT NULL DEFAULT false,
  "default_language"   text NOT NULL DEFAULT 'en' CHECK ("default_language" IN ('en', 'es')),
  "idle_seconds"       smallint NOT NULL DEFAULT 20 CHECK ("idle_seconds" BETWEEN 5 AND 300),
  "key_version"        smallint NOT NULL DEFAULT 1 CHECK ("key_version" >= 1),
  "public_key"         text NOT NULL,
  "private_key_enc"    text NOT NULL,
  "last_seen_at"       timestamptz,
  "clock_skew_seconds" int,
  "app_version"        text,
  "revoked_at"         timestamptz,
  "version"            int NOT NULL DEFAULT 1,
  "deleted_at"         timestamptz,
  "created_by"         uuid REFERENCES "core"."user"("id") ON DELETE SET NULL,
  "created_at"         timestamptz NOT NULL DEFAULT now(),
  "updated_at"         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "kiosk_devices_org_id_id_key" UNIQUE ("org_id", "id"),
  CONSTRAINT "kiosk_devices_token_hash_key" UNIQUE ("token_hash")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crew"."punches" (
  "id"                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id"                uuid NOT NULL REFERENCES "core"."organization"("id") ON DELETE CASCADE,
  "person_id"             uuid NOT NULL,
  "site_id"               uuid NOT NULL,
  "kind"                  text NOT NULL CHECK ("kind" IN ('in', 'out', 'break_start', 'break_end', 'switch')),
  "break_kind"            text CHECK ("break_kind" IN ('meal', 'rest')),
  "punched_at"            timestamptz NOT NULL,
  "work_date"             date NOT NULL,
  "week_start"            date NOT NULL,
  "area_id"               uuid,
  "pulse_job_id"          uuid,
  "source"                text NOT NULL CHECK ("source" IN ('kiosk', 'phone', 'web', 'import', 'edit', 'system', 'sample')),
  "device_id"             uuid,
  "client_ref"            text CHECK ("client_ref" IS NULL OR length("client_ref") BETWEEN 8 AND 80),
  "device_time"           timestamptz,
  "received_at"           timestamptz NOT NULL DEFAULT now(),
  "queued"                boolean NOT NULL DEFAULT false,
  "verified"              boolean NOT NULL DEFAULT true,
  "fence_distance_m"      int CHECK ("fence_distance_m" IS NULL OR "fence_distance_m" >= 0),
  "inside_fence"          boolean,
  "photo_id"              uuid,
  "flags"                 text[] NOT NULL DEFAULT '{}',
  "superseded_at"         timestamptz,
  "superseded_by_edit_id" uuid,
  "is_sample"             boolean NOT NULL DEFAULT false,
  "created_by"            uuid REFERENCES "core"."user"("id") ON DELETE SET NULL,
  "created_at"            timestamptz NOT NULL DEFAULT now(),
  "updated_at"            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "punches_org_id_id_key" UNIQUE ("org_id", "id"),
  CONSTRAINT "punches_break_kind_needed" CHECK (("kind" = 'break_start') = ("break_kind" IS NOT NULL)),
  CONSTRAINT "punches_week_holds_date" CHECK ("work_date" >= "week_start" AND "work_date" < "week_start" + 7),
  CONSTRAINT "punches_device_ref" CHECK ("client_ref" IS NULL OR "device_id" IS NOT NULL OR "source" = 'phone')
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crew"."punch_edits" (
  "id"           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id"       uuid NOT NULL REFERENCES "core"."organization"("id") ON DELETE CASCADE,
  "person_id"    uuid NOT NULL,
  "site_id"      uuid NOT NULL,
  "work_date"    date NOT NULL,
  "week_start"   date NOT NULL,
  "kind"         text NOT NULL CHECK ("kind" IN ('add', 'change', 'void')),
  "old_punch_id" uuid,
  "new_punch_id" uuid,
  "reason_code"  text NOT NULL CHECK ("reason_code" IN ('forgot_in', 'forgot_out', 'missed_break', 'wrong_time', 'wrong_site', 'wrong_job', 'duplicate', 'other')),
  "reason"       text NOT NULL CHECK (length(btrim("reason")) >= 3),
  "edited_by"    uuid REFERENCES "core"."user"("id") ON DELETE SET NULL,
  "edited_at"    timestamptz NOT NULL DEFAULT now(),
  "before"       jsonb,
  "after"        jsonb,
  "created_at"   timestamptz NOT NULL DEFAULT now(),
  "updated_at"   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "punch_edits_org_id_id_key" UNIQUE ("org_id", "id"),
  CONSTRAINT "punch_edits_shape" CHECK (
    ("kind" = 'add' AND "old_punch_id" IS NULL AND "new_punch_id" IS NOT NULL)
    OR ("kind" = 'change' AND "old_punch_id" IS NOT NULL AND "new_punch_id" IS NOT NULL)
    OR ("kind" = 'void' AND "old_punch_id" IS NOT NULL AND "new_punch_id" IS NULL))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crew"."time_segments" (
  "id"           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id"       uuid NOT NULL REFERENCES "core"."organization"("id") ON DELETE CASCADE,
  "person_id"    uuid NOT NULL,
  "site_id"      uuid NOT NULL,
  "work_date"    date NOT NULL,
  "start_at"     timestamptz NOT NULL,
  "end_at"       timestamptz NOT NULL,
  "minutes"      int NOT NULL CHECK ("minutes" >= 0),
  "kind"         text NOT NULL CHECK ("kind" IN ('work', 'paid_break', 'unpaid_break')),
  "area_id"      uuid,
  "pulse_job_id" uuid,
  "created_at"   timestamptz NOT NULL DEFAULT now(),
  "updated_at"   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "time_segments_org_id_id_key" UNIQUE ("org_id", "id"),
  CONSTRAINT "time_segments_order" CHECK ("end_at" >= "start_at")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crew"."time_days" (
  "org_id"               uuid NOT NULL REFERENCES "core"."organization"("id") ON DELETE CASCADE,
  "person_id"            uuid NOT NULL,
  "work_date"            date NOT NULL,
  "site_id"              uuid NOT NULL,
  "week_start"           date NOT NULL,
  "first_in"             timestamptz,
  "last_out"             timestamptz,
  "rounded_in"           timestamptz,
  "rounded_out"          timestamptz,
  "worked_minutes"       int NOT NULL DEFAULT 0 CHECK ("worked_minutes" >= 0),
  "paid_break_minutes"   int NOT NULL DEFAULT 0 CHECK ("paid_break_minutes" >= 0),
  "unpaid_break_minutes" int NOT NULL DEFAULT 0 CHECK ("unpaid_break_minutes" >= 0),
  "regular_minutes"      int NOT NULL DEFAULT 0 CHECK ("regular_minutes" >= 0),
  "ot_minutes"           int NOT NULL DEFAULT 0 CHECK ("ot_minutes" >= 0),
  "dt_minutes"           int NOT NULL DEFAULT 0 CHECK ("dt_minutes" >= 0),
  "time_off_minutes"     jsonb NOT NULL DEFAULT '{}'::jsonb,
  "exceptions"           text[] NOT NULL DEFAULT '{}',
  "shift_id"             uuid,
  "rules_id"             uuid,
  "built_at"             timestamptz NOT NULL DEFAULT now(),
  "created_at"           timestamptz NOT NULL DEFAULT now(),
  "updated_at"           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "time_days_pkey" PRIMARY KEY ("org_id", "person_id", "work_date"),
  CONSTRAINT "time_days_buckets_sum" CHECK ("regular_minutes" + "ot_minutes" + "dt_minutes" = "worked_minutes")
);
--> statement-breakpoint
-- Composite foreign keys to crew parents ('c' = cascade, 'n' = no action: punches keep people, sites
-- and areas, which are archived and never hard deleted outside the purge).
DO $$
DECLARE
  fk text[];
  fks constant text[][] := ARRAY[
    ['kiosk_devices', 'site_id', 'sites', 'n'],
    ['punches', 'person_id', 'people', 'n'],
    ['punches', 'site_id', 'sites', 'n'],
    ['punches', 'area_id', 'areas', 'n'],
    ['punches', 'device_id', 'kiosk_devices', 'n'],
    ['punches', 'photo_id', 'attachments', 'n'],
    ['punch_edits', 'person_id', 'people', 'n'],
    ['punch_edits', 'site_id', 'sites', 'n'],
    ['punch_edits', 'old_punch_id', 'punches', 'n'],
    ['punch_edits', 'new_punch_id', 'punches', 'n'],
    ['time_segments', 'person_id', 'people', 'c'],
    ['time_segments', 'site_id', 'sites', 'c'],
    ['time_days', 'person_id', 'people', 'c'],
    ['time_days', 'site_id', 'sites', 'c']
  ];
BEGIN
  FOREACH fk SLICE 1 IN ARRAY fks LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = fk[1] || '_' || fk[2] || '_fkey' AND connamespace = 'crew'::regnamespace) THEN
      EXECUTE format('ALTER TABLE "crew".%I ADD CONSTRAINT %I FOREIGN KEY ("org_id", %I) REFERENCES "crew".%I ("org_id", "id")%s',
        fk[1], fk[1] || '_' || fk[2] || '_fkey', fk[2], fk[3], CASE WHEN fk[4] = 'c' THEN ' ON DELETE CASCADE' ELSE '' END);
    END IF;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'punches_superseded_by_edit_fkey' AND connamespace = 'crew'::regnamespace) THEN
    ALTER TABLE "crew"."punches" ADD CONSTRAINT "punches_superseded_by_edit_fkey" FOREIGN KEY ("org_id", "superseded_by_edit_id")
      REFERENCES "crew"."punch_edits" ("org_id", "id") DEFERRABLE INITIALLY DEFERRED;
  END IF;
END $$;
--> statement-breakpoint
-- Unique keys and indexes ----------------------------------------------------------------------
CREATE UNIQUE INDEX IF NOT EXISTS "punches_client_ref_key" ON "crew"."punches" ("org_id", "device_id", "client_ref") WHERE "client_ref" IS NOT NULL AND "device_id" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "punches_phone_ref_key" ON "crew"."punches" ("org_id", "person_id", "client_ref") WHERE "client_ref" IS NOT NULL AND "device_id" IS NULL;
CREATE INDEX IF NOT EXISTS "punches_person_time_idx" ON "crew"."punches" ("org_id", "person_id", "punched_at");
CREATE INDEX IF NOT EXISTS "punches_site_date_idx" ON "crew"."punches" ("org_id", "site_id", "work_date");
CREATE INDEX IF NOT EXISTS "punches_site_week_idx" ON "crew"."punches" ("org_id", "site_id", "week_start");
CREATE INDEX IF NOT EXISTS "punches_person_week_idx" ON "crew"."punches" ("org_id", "person_id", "week_start") WHERE "superseded_at" IS NULL;
CREATE INDEX IF NOT EXISTS "punches_sample_idx" ON "crew"."punches" ("org_id") WHERE "is_sample";
CREATE INDEX IF NOT EXISTS "punch_edits_person_idx" ON "crew"."punch_edits" ("org_id", "person_id", "work_date");
CREATE INDEX IF NOT EXISTS "kiosk_devices_site_idx" ON "crew"."kiosk_devices" ("org_id", "site_id") WHERE "deleted_at" IS NULL;
CREATE INDEX IF NOT EXISTS "time_segments_site_date_idx" ON "crew"."time_segments" ("org_id", "site_id", "work_date");
CREATE INDEX IF NOT EXISTS "time_segments_job_date_idx" ON "crew"."time_segments" ("org_id", "pulse_job_id", "work_date");
CREATE INDEX IF NOT EXISTS "time_segments_person_date_idx" ON "crew"."time_segments" ("org_id", "person_id", "work_date");
CREATE INDEX IF NOT EXISTS "time_days_site_week_idx" ON "crew"."time_days" ("org_id", "site_id", "week_start");
CREATE INDEX IF NOT EXISTS "time_days_person_week_idx" ON "crew"."time_days" ("org_id", "person_id", "week_start");
CREATE INDEX IF NOT EXISTS "time_days_needs_fix_idx" ON "crew"."time_days" ("org_id", "site_id") WHERE cardinality("exceptions") > 0;
--> statement-breakpoint
-- Append only guards ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION "crew"."punches_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  -- Columns an UPDATE may touch: superseded once, photo once, a person column going to null.
  once_cols constant text[] := ARRAY['superseded_at', 'superseded_by_edit_id', 'photo_id'];
  person_cols constant text[] := ARRAY['created_by'];
  col text;
BEGIN
  IF current_setting('crew.allow_purge', true) = 'on' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF NOT EXISTS (SELECT 1 FROM "core"."organization" WHERE "id" = OLD."org_id") THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'crew.punches is append only' USING ERRCODE = 'KC003';
  END IF;
  IF (to_jsonb(NEW) - once_cols - person_cols - 'updated_at') <> (to_jsonb(OLD) - once_cols - person_cols - 'updated_at') THEN
    RAISE EXCEPTION 'crew.punches is append only' USING ERRCODE = 'KC003';
  END IF;
  FOREACH col IN ARRAY once_cols LOOP
    IF (to_jsonb(NEW) -> col) IS DISTINCT FROM (to_jsonb(OLD) -> col) AND jsonb_typeof(to_jsonb(OLD) -> col) <> 'null' THEN
      RAISE EXCEPTION 'crew.punches is append only: % is set once', col USING ERRCODE = 'KC003';
    END IF;
  END LOOP;
  FOREACH col IN ARRAY person_cols LOOP
    IF (to_jsonb(NEW) -> col) IS DISTINCT FROM (to_jsonb(OLD) -> col) AND jsonb_typeof(to_jsonb(NEW) -> col) <> 'null' THEN
      RAISE EXCEPTION 'crew.punches is append only' USING ERRCODE = 'KC003';
    END IF;
  END LOOP;
  RETURN NEW;
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "punches_append_only" ON "crew"."punches";
--> statement-breakpoint
CREATE TRIGGER "punches_append_only" BEFORE UPDATE OR DELETE ON "crew"."punches"
  FOR EACH ROW EXECUTE FUNCTION "crew"."punches_guard"();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "crew"."punch_edits_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('crew.allow_purge', true) = 'on' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF NOT EXISTS (SELECT 1 FROM "core"."organization" WHERE "id" = OLD."org_id") THEN
      RETURN OLD;
    END IF;
  ELSIF (to_jsonb(NEW) - 'edited_by') = (to_jsonb(OLD) - 'edited_by') AND NEW."edited_by" IS NULL THEN
    -- The 0001 rule: a deleted login blanks its name, nothing else changes.
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'crew.punch_edits is append only' USING ERRCODE = 'KC004';
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "punch_edits_append_only" ON "crew"."punch_edits";
--> statement-breakpoint
CREATE TRIGGER "punch_edits_append_only" BEFORE UPDATE OR DELETE ON "crew"."punch_edits"
  FOR EACH ROW EXECUTE FUNCTION "crew"."punch_edits_guard"();
--> statement-breakpoint
-- Row level security: the 0000 policy on each new table.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['kiosk_devices', 'punches', 'punch_edits', 'time_segments', 'time_days'] LOOP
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
    GRANT SELECT, INSERT, UPDATE, DELETE ON "crew"."kiosk_devices", "crew"."punches", "crew"."punch_edits", "crew"."time_segments", "crew"."time_days" TO crew_app;
  END IF;
EXCEPTION
  WHEN insufficient_privilege THEN
    RAISE NOTICE 'crew 0004: skipped the crew_app grants (not allowed for %).', current_user;
END $$;
