-- Crew 0012: a yearly salary on a dated wage. Hand written (never drizzle-kit push); mirrored for types in
-- apps/crew/src/server/db/schema/people.ts (`personWages.annualSalaryCents`).
--
-- A salaried person's pay is typed per year. The row keeps that amount in `annual_salary_cents` and still
-- keeps `wage_cents` (the hourly equivalent, the salary over 2080 hours, rounded half away from zero), so
-- every reader of `wage_cents` (Crew estimates, the Pulse wage bridge, the people file) works unchanged.
-- Null means the wage was typed per hour. Up to $10,000,000 a year. No new table, so no new RLS or grants.
-- Safe to run again.
ALTER TABLE "crew"."person_wages" ADD COLUMN IF NOT EXISTS "annual_salary_cents" int;
--> statement-breakpoint
ALTER TABLE "crew"."person_wages" DROP CONSTRAINT IF EXISTS "person_wages_annual_salary_cents_check";
--> statement-breakpoint
ALTER TABLE "crew"."person_wages" ADD CONSTRAINT "person_wages_annual_salary_cents_check"
  CHECK ("annual_salary_cents" IS NULL OR "annual_salary_cents" BETWEEN 0 AND 1000000000);
