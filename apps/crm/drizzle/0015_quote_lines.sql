/*
 * 0015_quote_lines: an approved quote keeps the lines it was priced with (DB-09, OR-07).
 *
 * 1. `commercial_quotes.lines`: the lines of the accepted Ledger estimate, copied when the quote is
 *    approved. A quote without an estimate has a total only, so it stays empty.
 * 2. The guard of 0012 lets a quote with an estimate get its first copy of the lines, and nothing else.
 * 3. Backfill: quotes approved with an estimate before this. Ledger refuses to edit an estimate once it is
 *    accepted, so its lines are still the ones of the approval. Only rows with no copy, so a second run
 *    changes nothing. A fresh database runs the CRM before Ledger and has no quotes, so it skips this.
 * 4. The CRM service role reads the lines where it already reads the estimate. `deploy/tenant-guards/runtime.sql`
 *    grants the same on a fresh setup.
 * The Projects service role gets no right on the new column: it reads no prices.
 */
ALTER TABLE "crm"."commercial_quotes" ADD COLUMN IF NOT EXISTS "lines" jsonb;
--> statement-breakpoint
ALTER TABLE "crm"."commercial_quotes" DROP CONSTRAINT IF EXISTS "commercial_quotes_lines_check";
--> statement-breakpoint
ALTER TABLE "crm"."commercial_quotes" ADD CONSTRAINT "commercial_quotes_lines_check"
  CHECK ("lines" IS NULL OR ("estimate_id" IS NOT NULL AND jsonb_typeof("lines") = 'array'));
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "crm"."keep_approved_quote"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."customer_name" IS NULL
     AND to_jsonb(NEW) - 'customer_name' = to_jsonb(OLD) - 'customer_name' THEN RETURN NEW; END IF;
  IF OLD."lines" IS NULL AND OLD."estimate_id" IS NOT NULL
     AND to_jsonb(NEW) - 'lines' = to_jsonb(OLD) - 'lines' THEN RETURN NEW; END IF;
  IF NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'quote_locked' USING ERRCODE = 'KR001',
      DETAIL = 'crm.commercial_quotes: an approved quote does not change';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF to_regclass('ledger.estimate_lines') IS NOT NULL THEN
    UPDATE "crm"."commercial_quotes" q
       SET "lines" = l."lines"
      FROM (SELECT "org_id", "estimate_id",
                   jsonb_agg(jsonb_build_object(
                     'description', "description",
                     'quantity', "quantity"::text,
                     'unitPrice', "unit_price"::text,
                     'amountCents', "amount_cents"::text,
                     'taxCents', "tax_cents"::text) ORDER BY "position", "id") AS "lines"
              FROM "ledger"."estimate_lines" e
             WHERE EXISTS (SELECT FROM "crm"."commercial_quotes" c
                            WHERE c."org_id" = e."org_id" AND c."estimate_id" = e."estimate_id")
             GROUP BY "org_id", "estimate_id") l
     WHERE l."org_id" = q."org_id"
       AND l."estimate_id" = q."estimate_id"
       AND q."lines" IS NULL;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF to_regclass('ledger.estimate_lines') IS NOT NULL
     AND EXISTS (SELECT FROM pg_roles WHERE rolname = 'kitstak_crm') THEN
    IF has_table_privilege('kitstak_crm', 'ledger.estimates', 'SELECT') THEN
      GRANT SELECT ("org_id", "estimate_id", "position", "id", "description", "quantity", "unit_price", "amount_cents", "tax_cents")
        ON "ledger"."estimate_lines" TO "kitstak_crm";
    END IF;
  END IF;
END $$;
