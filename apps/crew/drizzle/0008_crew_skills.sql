-- KitStak Crew, Phase 6: certifications and skills (docs/crew/SPEC.md 4.10, 5.6, 12 Phase 6).
-- Hand written (never drizzle-kit push); mirrored for types in apps/crew/src/server/db/schema/skills.ts.
--
-- Tables: certification_types, person_certifications, skills, person_skills, requirements. Same house rules
-- as 0000: org scoped rows, UNIQUE (org_id, id), composite FKs to crew parents, user columns ON DELETE SET NULL,
-- row level security with the crew_org_isolation policy, grants to crew_app.
--
-- Beyond the 5.6 column list:
--   * `certification_types`: `position` (column order in the matrix), `is_sample`, `version`.
--   * `person_certifications`: SRC columns (source, source_ref, import_batch_id, is_sample, created_by,
--     updated_by), `verified_at`, and a CHECK that a card never ends before it was earned. The live unique
--     key treats a blank earned date as one value (COALESCE), so a person holds one undated card per type.
--   * `skills`: `position`, `is_sample`, `version`. `core_item_id`, `pm_program_id` point into sibling schemas
--     and have no FK (the sibling may be absent); `area_id` is a composite FK to a Crew area.
--   * `person_skills`: `import_batch_id`, `is_sample`, `created_at`, `updated_at` (one row per person and skill,
--     the level is changed in place; the activity log keeps the history).
--   * `requirements`: `min_level` is needed for a skill and refused for a certification; `created_by`,
--     `is_sample`. `target_id` points at an area, a shift template or a shift and has no FK (three parents);
--     the reads join the live parent, so a requirement on a removed target is simply never read.
--   * `crew.attachments.owner_type = 'certification'` (0000) holds card copies: photos and PDF, at most 5 MB.
--
-- Delete order for tests and seeds: requirements, person_skills, person_certifications, skills,
-- certification_types (or let the person FKs cascade: certifications and skills cascade from crew.people,
-- so purging a person takes their rows; requirements cascade from their type or skill).
--
-- Safe to run again: every statement checks before it adds.
CREATE TABLE IF NOT EXISTS "crew"."certification_types" (
  "id"            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id"        uuid NOT NULL REFERENCES "core"."organization"("id") ON DELETE CASCADE,
  "code"          text NOT NULL CHECK ("code" ~ '^[A-Z][A-Z0-9_]{0,15}$'),
  "name"          text NOT NULL CHECK (length(btrim("name")) BETWEEN 1 AND 60),
  "valid_months"  smallint CHECK ("valid_months" IS NULL OR "valid_months" BETWEEN 1 AND 240),
  "warn_days"     smallint NOT NULL DEFAULT 30 CHECK ("warn_days" BETWEEN 0 AND 365),
  "card_required" boolean NOT NULL DEFAULT false,
  "position"      smallint NOT NULL DEFAULT 0,
  "is_sample"     boolean NOT NULL DEFAULT false,
  "version"       int NOT NULL DEFAULT 1,
  "deleted_at"    timestamptz,
  "created_at"    timestamptz NOT NULL DEFAULT now(),
  "updated_at"    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "certification_types_org_id_id_key" UNIQUE ("org_id", "id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crew"."person_certifications" (
  "id"                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id"             uuid NOT NULL REFERENCES "core"."organization"("id") ON DELETE CASCADE,
  "person_id"          uuid NOT NULL,
  "type_id"            uuid NOT NULL,
  "earned_on"          date,
  "expires_on"         date,
  "card_attachment_id" uuid,
  "verified_by"        uuid REFERENCES "core"."user"("id") ON DELETE SET NULL,
  "verified_at"        timestamptz,
  "note"               text CHECK ("note" IS NULL OR length("note") <= 500),
  "warned_soon_at"     timestamptz,
  "warned_expired_at"  timestamptz,
  "source"             text NOT NULL DEFAULT 'manual' CHECK ("source" IN ('manual', 'csv', 'kiosk', 'phone', 'agency_link', 'pulse', 'projects', 'wms', 'crm', 'system', 'sample')),
  "source_ref"         text,
  "import_batch_id"    uuid,
  "is_sample"          boolean NOT NULL DEFAULT false,
  "created_by"         uuid REFERENCES "core"."user"("id") ON DELETE SET NULL,
  "updated_by"         uuid REFERENCES "core"."user"("id") ON DELETE SET NULL,
  "version"            int NOT NULL DEFAULT 1,
  "deleted_at"         timestamptz,
  "created_at"         timestamptz NOT NULL DEFAULT now(),
  "updated_at"         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "person_certifications_org_id_id_key" UNIQUE ("org_id", "id"),
  CONSTRAINT "person_certifications_order" CHECK ("earned_on" IS NULL OR "expires_on" IS NULL OR "expires_on" >= "earned_on")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crew"."skills" (
  "id"            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id"        uuid NOT NULL REFERENCES "core"."organization"("id") ON DELETE CASCADE,
  "kind"          text NOT NULL CHECK ("kind" IN ('kit', 'line', 'program', 'other')),
  "name"          text NOT NULL CHECK (length(btrim("name")) BETWEEN 1 AND 80),
  "core_item_id"  uuid,
  "area_id"       uuid,
  "pm_program_id" uuid,
  "position"      smallint NOT NULL DEFAULT 0,
  "is_sample"     boolean NOT NULL DEFAULT false,
  "version"       int NOT NULL DEFAULT 1,
  "deleted_at"    timestamptz,
  "created_at"    timestamptz NOT NULL DEFAULT now(),
  "updated_at"    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "skills_org_id_id_key" UNIQUE ("org_id", "id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crew"."person_skills" (
  "id"              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id"          uuid NOT NULL REFERENCES "core"."organization"("id") ON DELETE CASCADE,
  "person_id"       uuid NOT NULL,
  "skill_id"        uuid NOT NULL,
  "level"           smallint NOT NULL CHECK ("level" BETWEEN 0 AND 3),
  "set_by"          uuid REFERENCES "core"."user"("id") ON DELETE SET NULL,
  "set_at"          timestamptz NOT NULL DEFAULT now(),
  "import_batch_id" uuid,
  "is_sample"       boolean NOT NULL DEFAULT false,
  "created_at"      timestamptz NOT NULL DEFAULT now(),
  "updated_at"      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "person_skills_org_id_id_key" UNIQUE ("org_id", "id"),
  CONSTRAINT "person_skills_person_skill_key" UNIQUE ("org_id", "person_id", "skill_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crew"."requirements" (
  "id"           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id"       uuid NOT NULL REFERENCES "core"."organization"("id") ON DELETE CASCADE,
  "target_type"  text NOT NULL CHECK ("target_type" IN ('area', 'shift_template', 'shift')),
  "target_id"    uuid NOT NULL,
  "cert_type_id" uuid,
  "skill_id"     uuid,
  "min_level"    smallint CHECK ("min_level" IS NULL OR "min_level" BETWEEN 0 AND 3),
  "created_by"   uuid REFERENCES "core"."user"("id") ON DELETE SET NULL,
  "is_sample"    boolean NOT NULL DEFAULT false,
  "created_at"   timestamptz NOT NULL DEFAULT now(),
  "updated_at"   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "requirements_org_id_id_key" UNIQUE ("org_id", "id"),
  CONSTRAINT "requirements_one_kind" CHECK (("cert_type_id" IS NULL) <> ("skill_id" IS NULL)),
  CONSTRAINT "requirements_level_shape" CHECK (("skill_id" IS NULL AND "min_level" IS NULL) OR ("skill_id" IS NOT NULL AND "min_level" IS NOT NULL))
);
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'person_certifications_person_id_fkey' AND connamespace = 'crew'::regnamespace) THEN
    ALTER TABLE "crew"."person_certifications" ADD CONSTRAINT "person_certifications_person_id_fkey" FOREIGN KEY ("org_id", "person_id") REFERENCES "crew"."people" ("org_id", "id") ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'person_certifications_type_id_fkey' AND connamespace = 'crew'::regnamespace) THEN
    ALTER TABLE "crew"."person_certifications" ADD CONSTRAINT "person_certifications_type_id_fkey" FOREIGN KEY ("org_id", "type_id") REFERENCES "crew"."certification_types" ("org_id", "id") ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'skills_area_id_fkey' AND connamespace = 'crew'::regnamespace) THEN
    ALTER TABLE "crew"."skills" ADD CONSTRAINT "skills_area_id_fkey" FOREIGN KEY ("org_id", "area_id") REFERENCES "crew"."areas" ("org_id", "id") ON DELETE SET NULL ("area_id");
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'person_skills_person_id_fkey' AND connamespace = 'crew'::regnamespace) THEN
    ALTER TABLE "crew"."person_skills" ADD CONSTRAINT "person_skills_person_id_fkey" FOREIGN KEY ("org_id", "person_id") REFERENCES "crew"."people" ("org_id", "id") ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'person_skills_skill_id_fkey' AND connamespace = 'crew'::regnamespace) THEN
    ALTER TABLE "crew"."person_skills" ADD CONSTRAINT "person_skills_skill_id_fkey" FOREIGN KEY ("org_id", "skill_id") REFERENCES "crew"."skills" ("org_id", "id") ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'requirements_cert_type_id_fkey' AND connamespace = 'crew'::regnamespace) THEN
    ALTER TABLE "crew"."requirements" ADD CONSTRAINT "requirements_cert_type_id_fkey" FOREIGN KEY ("org_id", "cert_type_id") REFERENCES "crew"."certification_types" ("org_id", "id") ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'requirements_skill_id_fkey' AND connamespace = 'crew'::regnamespace) THEN
    ALTER TABLE "crew"."requirements" ADD CONSTRAINT "requirements_skill_id_fkey" FOREIGN KEY ("org_id", "skill_id") REFERENCES "crew"."skills" ("org_id", "id") ON DELETE CASCADE;
  END IF;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "certification_types_code_key" ON "crew"."certification_types" ("org_id", lower("code")) WHERE "deleted_at" IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "person_certifications_live_key" ON "crew"."person_certifications" ("org_id", "person_id", "type_id", COALESCE("earned_on", '0001-01-01'::date)) WHERE "deleted_at" IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "person_certifications_source_ref_key" ON "crew"."person_certifications" ("org_id", "source", "source_ref") WHERE "source_ref" IS NOT NULL AND "deleted_at" IS NULL;
CREATE INDEX IF NOT EXISTS "person_certifications_expires_idx" ON "crew"."person_certifications" ("org_id", "expires_on") WHERE "deleted_at" IS NULL;
CREATE INDEX IF NOT EXISTS "person_certifications_person_idx" ON "crew"."person_certifications" ("org_id", "person_id") WHERE "deleted_at" IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "skills_name_key" ON "crew"."skills" ("org_id", "kind", lower("name")) WHERE "deleted_at" IS NULL;
CREATE INDEX IF NOT EXISTS "person_skills_skill_idx" ON "crew"."person_skills" ("org_id", "skill_id");
CREATE UNIQUE INDEX IF NOT EXISTS "requirements_key" ON "crew"."requirements" ("org_id", "target_type", "target_id", COALESCE("cert_type_id", "skill_id"));
CREATE INDEX IF NOT EXISTS "requirements_target_idx" ON "crew"."requirements" ("org_id", "target_id");
--> statement-breakpoint
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['certification_types', 'person_certifications', 'skills', 'person_skills', 'requirements'] LOOP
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
    GRANT SELECT, INSERT, UPDATE, DELETE ON "crew"."certification_types", "crew"."person_certifications", "crew"."skills", "crew"."person_skills", "crew"."requirements" TO crew_app;
  END IF;
EXCEPTION
  WHEN insufficient_privilege THEN
    RAISE NOTICE 'crew 0007: skipped the crew_app grants (not allowed for %).', current_user;
END $$;
