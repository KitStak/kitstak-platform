-- Manual material list on a project (fallback FB-01).
--
-- pm.material_requirements: what a project needs, typed by hand: a name, an optional SKU or part
-- number as text, a quantity and unit, the day it is needed and where it stands (needed, ordered,
-- on hand). It is a plan only. It holds no stock balance and reserves nothing; inventory
-- reservations stay with the WMS.
CREATE TABLE IF NOT EXISTS "pm"."material_requirements" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id" uuid NOT NULL REFERENCES "core"."organization"("id") ON DELETE CASCADE,
  "project_id" uuid NOT NULL REFERENCES "pm"."projects"("id") ON DELETE CASCADE,
  "name" text NOT NULL,
  "sku" text,
  "quantity" numeric(14,3) NOT NULL,
  "unit" text NOT NULL DEFAULT 'each',
  "needed_by" date,
  "status" text NOT NULL DEFAULT 'needed',
  "note" text,
  "created_by" uuid,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "deleted_at" timestamptz,
  CONSTRAINT "material_requirements_name_check" CHECK (char_length("name") BETWEEN 1 AND 120 AND "name" = btrim("name")),
  CONSTRAINT "material_requirements_sku_check" CHECK ("sku" IS NULL OR char_length("sku") BETWEEN 1 AND 80),
  CONSTRAINT "material_requirements_quantity_check" CHECK ("quantity" > 0 AND "quantity" < 100000000),
  CONSTRAINT "material_requirements_unit_check" CHECK (char_length("unit") BETWEEN 1 AND 20),
  CONSTRAINT "material_requirements_status_check" CHECK ("status" IN ('needed','ordered','on_hand')),
  CONSTRAINT "material_requirements_note_check" CHECK ("note" IS NULL OR char_length("note") <= 500)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "material_requirements_project_idx" ON "pm"."material_requirements" ("org_id","project_id") WHERE "deleted_at" IS NULL;
--> statement-breakpoint
ALTER TABLE "pm"."material_requirements" ENABLE ROW LEVEL SECURITY;
