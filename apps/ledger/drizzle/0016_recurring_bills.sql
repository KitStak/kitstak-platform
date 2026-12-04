/*
 * 0016_recurring_bills: recurring bills (docs/integration/OVERHEAD.md 4, docs/ledger/SPEC.md 4.7).
 *
 * A recurring bill is a template like a recurring invoice: a vendor, a cadence (weekly, monthly on a
 * day or the last day, quarterly), the next run date, an optional end date, terms, a memo and its
 * lines (description, account, amount). On each due run date the cron tick makes a DRAFT bill
 * (`bills.source = 'recurring'`, `source_ref = rbill:<template id>:<run date>`, already allowed by the
 * source CHECK and kept unique by `bills_source_ref_key`). A run never approves, never posts and never
 * sends email: a person checks and approves each draft.
 *
 * New tables `recurring_bills` and `recurring_bill_lines` with UNIQUE (org_id, id), composite FKs,
 * the vendor org guard, RLS `ledger_org_isolation` and grants to `ledger_app`. No money column changes
 * on existing tables. Person columns ON DELETE SET NULL. Safe to run again.
 */
CREATE TABLE IF NOT EXISTS "ledger"."recurring_bills" (
  "id"               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id"           uuid NOT NULL REFERENCES "core"."organization"("id") ON DELETE CASCADE,
  "vendor_id"        uuid NOT NULL REFERENCES "core"."vendors"("id"),
  "name"             text NOT NULL CHECK (btrim("name") <> '' AND length("name") <= 200),
  "cadence"          text NOT NULL CHECK ("cadence" IN ('weekly', 'monthly', 'quarterly')),
  "weekday"          smallint CHECK ("weekday" IS NULL OR "weekday" BETWEEN 0 AND 6),
  "day_of_month"     smallint CHECK ("day_of_month" IS NULL OR "day_of_month" BETWEEN 1 AND 28),
  "last_day"         boolean NOT NULL DEFAULT false,
  "month_of_quarter" smallint CHECK ("month_of_quarter" IS NULL OR "month_of_quarter" BETWEEN 1 AND 3),
  "next_run_date"    date NOT NULL,
  "end_date"         date,
  "terms_id"         uuid,
  "memo"             text CHECK ("memo" IS NULL OR length("memo") <= 2000),
  "active"           boolean NOT NULL DEFAULT true,
  "created_by"       uuid REFERENCES "core"."user"("id") ON DELETE SET NULL,
  "updated_by"       uuid REFERENCES "core"."user"("id") ON DELETE SET NULL,
  "is_sample"        boolean NOT NULL DEFAULT false,
  "version"          int NOT NULL DEFAULT 1,
  "created_at"       timestamptz NOT NULL DEFAULT now(),
  "updated_at"       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "recurring_bills_org_id_id_key" UNIQUE ("org_id", "id"),
  CONSTRAINT "recurring_bills_shape_check" CHECK (
    ("cadence" = 'weekly' AND "weekday" IS NOT NULL)
    OR ("cadence" IN ('monthly', 'quarterly') AND ("day_of_month" IS NOT NULL OR "last_day"))
  ),
  CONSTRAINT "recurring_bills_terms_id_fkey" FOREIGN KEY ("org_id", "terms_id") REFERENCES "ledger"."terms" ("org_id", "id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ledger"."recurring_bill_lines" (
  "id"                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id"            uuid NOT NULL REFERENCES "core"."organization"("id") ON DELETE CASCADE,
  "recurring_bill_id" uuid NOT NULL,
  "position"          int NOT NULL DEFAULT 0,
  "description"       text NOT NULL DEFAULT '' CHECK (length("description") <= 500),
  "account_id"        uuid NOT NULL,
  "amount_cents"      "ledger"."cents" NOT NULL CHECK ("amount_cents" >= 0),
  "created_at"        timestamptz NOT NULL DEFAULT now(),
  "updated_at"        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "recurring_bill_lines_org_id_id_key" UNIQUE ("org_id", "id"),
  CONSTRAINT "recurring_bill_lines_recurring_bill_id_fkey" FOREIGN KEY ("org_id", "recurring_bill_id") REFERENCES "ledger"."recurring_bills" ("org_id", "id") ON DELETE CASCADE,
  CONSTRAINT "recurring_bill_lines_account_id_fkey" FOREIGN KEY ("org_id", "account_id") REFERENCES "ledger"."accounts" ("org_id", "id")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "recurring_bills_due_idx" ON "ledger"."recurring_bills" ("org_id", "next_run_date") WHERE "active";
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "recurring_bills_vendor_idx" ON "ledger"."recurring_bills" ("org_id", "vendor_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "recurring_bill_lines_position_idx" ON "ledger"."recurring_bill_lines" ("org_id", "recurring_bill_id", "position");
--> statement-breakpoint
DROP TRIGGER IF EXISTS "recurring_bills_party_org" ON "ledger"."recurring_bills";
--> statement-breakpoint
CREATE TRIGGER "recurring_bills_party_org" BEFORE INSERT OR UPDATE OF "vendor_id" ON "ledger"."recurring_bills"
  FOR EACH ROW EXECUTE FUNCTION "ledger"."guard_party_org"('vendor_id');
--> statement-breakpoint
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['recurring_bills', 'recurring_bill_lines'] LOOP
    EXECUTE format('ALTER TABLE "ledger".%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS "ledger_org_isolation" ON "ledger".%I', t);
    EXECUTE format(
      'CREATE POLICY "ledger_org_isolation" ON "ledger".%I AS PERMISSIVE FOR ALL TO PUBLIC '
      || 'USING ("org_id" = (SELECT NULLIF(current_setting(''ledger.org_id'', true), '''')::uuid)) '
      || 'WITH CHECK ("org_id" = (SELECT NULLIF(current_setting(''ledger.org_id'', true), '''')::uuid))',
      t
    );
  END LOOP;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ledger_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "ledger"."recurring_bills", "ledger"."recurring_bill_lines" TO ledger_app;
  END IF;
EXCEPTION
  WHEN insufficient_privilege THEN
    RAISE NOTICE 'ledger 0016: skipped GRANT on the recurring bill tables (not allowed for %).', current_user;
END $$;
