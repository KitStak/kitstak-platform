/*
 * 0012_quote_customer_name: an approved quote keeps the customer name it was approved with (DB-09).
 *
 * 1. `commercial_quotes.customer_name`: the customer's name, copied when the quote is approved. Every row is
 *    an approved quote, there is no draft.
 * 2. Backfill: quotes approved before this get the customer's name as it is now, which is what they show
 *    today. An earlier name cannot be recovered. Only rows with no copy, so a second run changes nothing.
 *    A fresh database runs the CRM before Core creates the customers and has no quotes, so it skips this.
 * 3. A trigger refuses any later change of the row (KR001, message quote_locked). The first copy of the
 *    name is allowed. A wrong quote is corrected on a new deal. Deleting the organization still removes it.
 * 4. The Projects service role reads the name where it already reads the quote's title. It still cannot
 *    read the price. `deploy/tenant-guards/runtime.sql` grants the same on a fresh setup.
 */
ALTER TABLE "crm"."commercial_quotes" ADD COLUMN IF NOT EXISTS "customer_name" text;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "crm"."keep_approved_quote"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."customer_name" IS NULL
     AND to_jsonb(NEW) - 'customer_name' = to_jsonb(OLD) - 'customer_name' THEN RETURN NEW; END IF;
  IF NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'quote_locked' USING ERRCODE = 'KR001',
      DETAIL = 'crm.commercial_quotes: an approved quote does not change';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "keep_approved_quote" ON "crm"."commercial_quotes";
--> statement-breakpoint
CREATE TRIGGER "keep_approved_quote" BEFORE UPDATE ON "crm"."commercial_quotes"
FOR EACH ROW EXECUTE FUNCTION "crm"."keep_approved_quote"();
--> statement-breakpoint
DO $$
BEGIN
  IF to_regclass('core.customers') IS NOT NULL THEN
    UPDATE "crm"."commercial_quotes" q
       SET "customer_name" = c."name"
      FROM "core"."customers" c
     WHERE c."id" = q."customer_id"
       AND c."org_id" = q."org_id"
       AND q."customer_name" IS NULL;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'kitstak_projects')
     AND has_column_privilege('kitstak_projects', 'crm.commercial_quotes', 'title', 'SELECT') THEN
    GRANT SELECT ("customer_name") ON "crm"."commercial_quotes" TO "kitstak_projects";
  END IF;
END $$;
