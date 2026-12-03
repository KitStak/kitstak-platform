-- Crew 0011: when each person can work (polish round 3). Hand written (never drizzle-kit push); mirrored for
-- types in apps/crew/src/server/db/schema/people.ts (`personAvailability`).
--
-- One row per person and weekday (0 = Sunday). `available` false means "cannot work that day". With
-- `available` true, `from_minute` and `to_minute` (minutes after midnight in the site's zone) limit the hours;
-- both null means any time that day. A person with no rows has said nothing, and the schedule treats them as
-- free. `until_date` is the last day the pattern holds (null = no end); after it the person is free again.
-- The schedule warns, and asks for a typed reason, when someone is put on a shift outside what they gave.
-- Same house rules as 0000: org scoped, composite FK to the person (cascades), user columns ON DELETE SET
-- NULL, row level security with crew_org_isolation, grants to crew_app. Safe to run again.
CREATE TABLE IF NOT EXISTS "crew"."person_availability" (
  "id"          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id"      uuid NOT NULL REFERENCES "core"."organization"("id") ON DELETE CASCADE,
  "person_id"   uuid NOT NULL,
  "weekday"     smallint NOT NULL CHECK ("weekday" BETWEEN 0 AND 6),
  "available"   boolean NOT NULL DEFAULT true,
  "from_minute" int CHECK ("from_minute" IS NULL OR "from_minute" BETWEEN 0 AND 1439),
  "to_minute"   int CHECK ("to_minute" IS NULL OR "to_minute" BETWEEN 1 AND 1440),
  "until_date"  date,
  "updated_by"  uuid REFERENCES "core"."user"("id") ON DELETE SET NULL,
  "created_at"  timestamptz NOT NULL DEFAULT now(),
  "updated_at"  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "person_availability_org_id_id_key" UNIQUE ("org_id", "id"),
  CONSTRAINT "person_availability_day_key" UNIQUE ("org_id", "person_id", "weekday"),
  CONSTRAINT "person_availability_hours_check" CHECK (
    ("from_minute" IS NULL AND "to_minute" IS NULL)
    OR ("from_minute" IS NOT NULL AND "to_minute" IS NOT NULL AND "to_minute" > "from_minute")
  )
);
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'person_availability_person_id_fkey' AND connamespace = 'crew'::regnamespace) THEN
    ALTER TABLE "crew"."person_availability" ADD CONSTRAINT "person_availability_person_id_fkey" FOREIGN KEY ("org_id", "person_id") REFERENCES "crew"."people" ("org_id", "id") ON DELETE CASCADE;
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE "crew"."person_availability" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "crew_org_isolation" ON "crew"."person_availability";
CREATE POLICY "crew_org_isolation" ON "crew"."person_availability" AS PERMISSIVE FOR ALL TO PUBLIC
  USING ("org_id" = (SELECT NULLIF(current_setting('crew.org_id', true), '')::uuid))
  WITH CHECK ("org_id" = (SELECT NULLIF(current_setting('crew.org_id', true), '')::uuid));
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'crew_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "crew"."person_availability" TO crew_app;
  END IF;
EXCEPTION
  WHEN insufficient_privilege THEN
    RAISE NOTICE 'crew 0011: skipped the crew_app grants (not allowed for %).', current_user;
END $$;
