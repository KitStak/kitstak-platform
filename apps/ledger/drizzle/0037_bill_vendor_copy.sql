/*
 * 0037_bill_vendor_copy: an approved bill keeps the vendor name it was approved with (DB-09).
 *
 * The vendor's name lived only on `core.vendors`, so renaming a vendor changed every bill already
 * posted. Same rule as invoices (0018 and 0032), for bills and vendor credits:
 *
 * 1. `bills.vendor_name`: the vendor's name, copied when the bill is approved or imported. Null on a
 *    draft, which reads the vendor live.
 * 2. A trigger refuses a change of the vendor or of the copy once the bill is past draft (KL012,
 *    message bill_vendor_locked). The first copy is allowed, and so is the purge switch.
 * 3. Backfill: bills already past draft get the vendor's name as it is now, which is what they show
 *    today. An earlier name cannot be recovered. Only rows with no copy, so a second run changes nothing.
 *
 * The trigger comes before the backfill: Postgres refuses to drop a trigger on a table with deferred
 * checks waiting. No money column changes and the closed month guard (KL003) does not look at the copy.
 */
ALTER TABLE "ledger"."bills" ADD COLUMN IF NOT EXISTS "vendor_name" text;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "ledger"."keep_approved_bill_vendor"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."status" = 'draft' OR current_setting('ledger.allow_purge', true) = 'on' THEN RETURN NEW; END IF;
  IF NEW."vendor_id" IS DISTINCT FROM OLD."vendor_id"
     OR (OLD."vendor_name" IS NOT NULL AND NEW."vendor_name" IS DISTINCT FROM OLD."vendor_name") THEN
    RAISE EXCEPTION 'bill_vendor_locked' USING ERRCODE = 'KL012',
      DETAIL = 'ledger.bills: the vendor of an approved bill does not change';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "keep_approved_bill_vendor" ON "ledger"."bills";
--> statement-breakpoint
CREATE TRIGGER "keep_approved_bill_vendor"
BEFORE UPDATE OF "vendor_id", "vendor_name" ON "ledger"."bills"
FOR EACH ROW EXECUTE FUNCTION "ledger"."keep_approved_bill_vendor"();
--> statement-breakpoint
UPDATE "ledger"."bills" b
   SET "vendor_name" = v."name"
  FROM "core"."vendors" v
 WHERE v."id" = b."vendor_id"
   AND v."org_id" = b."org_id"
   AND b."status" <> 'draft'
   AND b."vendor_name" IS NULL;
