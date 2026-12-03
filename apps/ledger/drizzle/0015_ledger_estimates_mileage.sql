/*
 * 0015_ledger_estimates_mileage: polish round 3.
 *
 * 1. An estimate can carry a discount, like an invoice (SPEC 4.5.4): `estimate_lines.source_ref`
 *    marks the negative discount lines (`discount:percent:10`, `discount:amount:50.00`), the same
 *    marker `invoice_lines.source_ref` uses, so "Turn into invoice" carries the discount over as it
 *    was quoted. Only discount markers are allowed here.
 * 2. Mileage: a person is paid back for miles they drove for work. A mileage expense is a
 *    reimbursement with `miles`, the `mile_rate` it was paid at (kept, so a later rate change never
 *    moves an old expense) and where the trip went (`trip_from`, `trip_to`). The amount is miles
 *    times the rate, to the cent. `settings.mileage_rate` is the shop's rate per mile (0.70 to start;
 *    set your own in Settings) and `settings.mileage_account_id` the cost account it goes to (null:
 *    the travel account).
 *
 * No money column changes. No new person column. Safe to run again.
 */
ALTER TABLE "ledger"."estimate_lines" ADD COLUMN IF NOT EXISTS "source_ref" text;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'estimate_lines_source_ref_check') THEN
    ALTER TABLE "ledger"."estimate_lines" ADD CONSTRAINT "estimate_lines_source_ref_check"
      CHECK ("source_ref" IS NULL OR ("source_ref" LIKE 'discount:%' AND length("source_ref") <= 80));
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE "ledger"."expenses" ADD COLUMN IF NOT EXISTS "miles" numeric(10, 1);
--> statement-breakpoint
ALTER TABLE "ledger"."expenses" ADD COLUMN IF NOT EXISTS "mile_rate" numeric(8, 4);
--> statement-breakpoint
ALTER TABLE "ledger"."expenses" ADD COLUMN IF NOT EXISTS "trip_from" text;
--> statement-breakpoint
ALTER TABLE "ledger"."expenses" ADD COLUMN IF NOT EXISTS "trip_to" text;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'expenses_mileage_check') THEN
    ALTER TABLE "ledger"."expenses" ADD CONSTRAINT "expenses_mileage_check" CHECK (
      ("miles" IS NULL AND "mile_rate" IS NULL AND "trip_from" IS NULL AND "trip_to" IS NULL)
      OR ("kind" = 'reimbursement' AND "miles" > 0 AND "miles" <= 10000 AND "mile_rate" >= 0 AND "mile_rate" <= 10
          AND (("trip_from" IS NULL OR length("trip_from") <= 200) AND ("trip_to" IS NULL OR length("trip_to") <= 200)))
    );
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE "ledger"."settings" ADD COLUMN IF NOT EXISTS "mileage_rate" numeric(8, 4) NOT NULL DEFAULT 0.7000;
--> statement-breakpoint
ALTER TABLE "ledger"."settings" ADD COLUMN IF NOT EXISTS "mileage_account_id" uuid;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'settings_mileage_rate_check') THEN
    ALTER TABLE "ledger"."settings" ADD CONSTRAINT "settings_mileage_rate_check" CHECK ("mileage_rate" >= 0 AND "mileage_rate" <= 10);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'settings_mileage_account_fkey') THEN
    ALTER TABLE "ledger"."settings" ADD CONSTRAINT "settings_mileage_account_fkey"
      FOREIGN KEY ("org_id", "mileage_account_id") REFERENCES "ledger"."accounts" ("org_id", "id");
  END IF;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "expenses_mileage_idx" ON "ledger"."expenses" ("org_id", "spent_on") WHERE "miles" IS NOT NULL;
