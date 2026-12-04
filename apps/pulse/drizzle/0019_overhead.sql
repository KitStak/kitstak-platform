-- Repeating company costs for the Overhead page (docs/integration/OVERHEAD.md section 3).
--
-- A repeating cost is a template: rent, insurance, a salaried person's pay. The 15 minute tick
-- (`runDueRecurringCosts` in src/server/domain/overhead.ts) makes one company cost row a month from
-- it, as `source = 'system'`, `source_ref = repeat:<id>:<YYYY-MM>`, dated the run day of that month,
-- never ahead of today and never in a closed month. When KitStak Ledger is connected the tick makes
-- none: Ledger's recurring bills do that job and feed Pulse.
--
--   category      one of the company cost categories (rent, utilities, equipment, salaried_staff,
--                 insurance, other)
--   amount_cents  above zero, whole cents
--   day_of_month  1 to 28, or null for the last day of the month
--   starts_on, ends_on  the first and the last day a run may fall on (ends_on null: no end)
--   active        false while paused
--
-- RLS like 0007 (one policy on org_id), UNIQUE (org_id, id) and a composite site key like 0000.
-- No row is touched. Safe to run again.
CREATE TABLE IF NOT EXISTS "pulse"."recurring_costs" (
  "id"           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id"       uuid NOT NULL REFERENCES "core"."organization"("id") ON DELETE CASCADE,
  "site_id"      uuid,
  "category"     text NOT NULL CHECK ("category" IN ('rent', 'utilities', 'equipment', 'salaried_staff', 'insurance', 'other')),
  "amount_cents" bigint NOT NULL CHECK ("amount_cents" > 0 AND "amount_cents" <= 10000000000000),
  "vendor"       text,
  "note"         text,
  "day_of_month" smallint CHECK ("day_of_month" IS NULL OR "day_of_month" BETWEEN 1 AND 28),
  "starts_on"    date NOT NULL,
  "ends_on"      date,
  "active"       boolean NOT NULL DEFAULT true,
  "version"      int NOT NULL DEFAULT 1,
  "created_by"   uuid REFERENCES "core"."user"("id") ON DELETE SET NULL,
  "updated_by"   uuid REFERENCES "core"."user"("id") ON DELETE SET NULL,
  "created_at"   timestamptz NOT NULL DEFAULT now(),
  "updated_at"   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "recurring_costs_dates_check" CHECK ("ends_on" IS NULL OR "ends_on" >= "starts_on"),
  CONSTRAINT "recurring_costs_org_id_id_key" UNIQUE ("org_id", "id"),
  CONSTRAINT "recurring_costs_site_id_fkey" FOREIGN KEY ("org_id", "site_id") REFERENCES "pulse"."sites" ("org_id", "id")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "recurring_costs_org_idx" ON "pulse"."recurring_costs" ("org_id", "active");
--> statement-breakpoint
ALTER TABLE "pulse"."recurring_costs" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "pulse_org_isolation" ON "pulse"."recurring_costs";
--> statement-breakpoint
CREATE POLICY "pulse_org_isolation" ON "pulse"."recurring_costs" AS PERMISSIVE FOR ALL TO PUBLIC
  USING ("org_id" = (SELECT NULLIF(current_setting('pulse.org_id', true), '')::uuid))
  WITH CHECK ("org_id" = (SELECT NULLIF(current_setting('pulse.org_id', true), '')::uuid));
--> statement-breakpoint
-- The plain role of the database guard (0009) gets the same rights as on every other pulse table.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pulse_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "pulse"."recurring_costs" TO pulse_app;
  END IF;
END $$;
