/*
 * 0014_ledger_polish: polish round 2 (estimates, voids, recurring that sends itself, invoice files).
 *
 * 1. A payment received and a deposit can be voided (a bounced check, the wrong customer):
 *    `voided_at`, `voided_by`, `void_reason` with CHECK a reason. A void is a change to a posted
 *    document, so the closed month guard (KL003) now counts `voided_at` on both tables.
 * 2. A recurring invoice can send itself: `send_mode` ('draft' makes a draft for a person to check,
 *    'send' numbers, posts and emails it on the run date), its own `email_subject` and
 *    `email_message`, and the last time a send on its own did not go (`last_send_error`,
 *    `last_send_error_at`, `last_send_invoice_id`), so Home can say so.
 * 3. `emails.message`: the person's own words for one send (a recurring template's message, an
 *    estimate's note). `emails.kind` gains 'estimate'.
 * 4. Files on invoices and estimates: `attachments.send_with_email` (the file goes with the email)
 *    and `attachments.entity_type` gains 'estimate'.
 * 5. Estimates (quotes): `estimates`, `estimate_lines` and `estimate_links` (the no login view link
 *    where the customer accepts or declines, a hash only like `public_links`). Numbers EST-1001 as
 *    one more `number_sequences` document type. An estimate posts nothing; "Turn into invoice"
 *    copies its lines to a draft invoice and keeps `estimates.invoice_id`.
 *
 * Every new table has RLS `ledger_org_isolation`, `UNIQUE (org_id, id)`, composite FKs and the
 * ledger_app grants. Person columns are ON DELETE SET NULL like every other. Safe to run again.
 */
ALTER TABLE "ledger"."payments" ADD COLUMN IF NOT EXISTS "voided_at" timestamptz;
--> statement-breakpoint
ALTER TABLE "ledger"."payments" ADD COLUMN IF NOT EXISTS "voided_by" uuid REFERENCES "core"."user"("id") ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE "ledger"."payments" ADD COLUMN IF NOT EXISTS "void_reason" text;
--> statement-breakpoint
ALTER TABLE "ledger"."deposits" ADD COLUMN IF NOT EXISTS "voided_at" timestamptz;
--> statement-breakpoint
ALTER TABLE "ledger"."deposits" ADD COLUMN IF NOT EXISTS "voided_by" uuid REFERENCES "core"."user"("id") ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE "ledger"."deposits" ADD COLUMN IF NOT EXISTS "void_reason" text;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payments_void_reason_check') THEN
    ALTER TABLE "ledger"."payments" ADD CONSTRAINT "payments_void_reason_check" CHECK ("voided_at" IS NULL OR ("void_reason" IS NOT NULL AND btrim("void_reason") <> ''));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'deposits_void_reason_check') THEN
    ALTER TABLE "ledger"."deposits" ADD CONSTRAINT "deposits_void_reason_check" CHECK ("voided_at" IS NULL OR ("void_reason" IS NOT NULL AND btrim("void_reason") <> ''));
  END IF;
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "payments_closed_month" ON "ledger"."payments";
--> statement-breakpoint
CREATE TRIGGER "payments_closed_month" BEFORE INSERT OR UPDATE OR DELETE ON "ledger"."payments" FOR EACH ROW
  EXECUTE FUNCTION "ledger"."guard_closed_document"('received_on', '', 'kind', 'customer_id', 'received_on', 'amount_cents', 'deposit_to_account_id', 'refund_of_payment_id', 'refund_of_credit_note_id', 'voided_at');
--> statement-breakpoint
DROP TRIGGER IF EXISTS "deposits_closed_month" ON "ledger"."deposits";
--> statement-breakpoint
CREATE TRIGGER "deposits_closed_month" BEFORE INSERT OR UPDATE OR DELETE ON "ledger"."deposits" FOR EACH ROW
  EXECUTE FUNCTION "ledger"."guard_closed_document"('deposited_on', '', 'bank_account_id', 'deposited_on', 'total_cents', 'fee_cents', 'fee_account_id', 'voided_at');
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "payments_deposit_idx" ON "ledger"."payments" ("org_id", "deposit_id") WHERE "deposit_id" IS NOT NULL;
--> statement-breakpoint
ALTER TABLE "ledger"."recurring_invoices" ADD COLUMN IF NOT EXISTS "send_mode" text NOT NULL DEFAULT 'draft';
--> statement-breakpoint
ALTER TABLE "ledger"."recurring_invoices" ADD COLUMN IF NOT EXISTS "email_subject" text;
--> statement-breakpoint
ALTER TABLE "ledger"."recurring_invoices" ADD COLUMN IF NOT EXISTS "email_message" text;
--> statement-breakpoint
ALTER TABLE "ledger"."recurring_invoices" ADD COLUMN IF NOT EXISTS "last_send_error" text;
--> statement-breakpoint
ALTER TABLE "ledger"."recurring_invoices" ADD COLUMN IF NOT EXISTS "last_send_error_at" timestamptz;
--> statement-breakpoint
ALTER TABLE "ledger"."recurring_invoices" ADD COLUMN IF NOT EXISTS "last_send_invoice_id" uuid;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'recurring_invoices_send_mode_check') THEN
    ALTER TABLE "ledger"."recurring_invoices" ADD CONSTRAINT "recurring_invoices_send_mode_check" CHECK ("send_mode" IN ('draft', 'send'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'recurring_invoices_email_words_check') THEN
    ALTER TABLE "ledger"."recurring_invoices" ADD CONSTRAINT "recurring_invoices_email_words_check"
      CHECK (("email_subject" IS NULL OR length("email_subject") <= 200) AND ("email_message" IS NULL OR length("email_message") <= 4000));
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE "ledger"."emails" ADD COLUMN IF NOT EXISTS "message" text;
--> statement-breakpoint
ALTER TABLE "ledger"."emails" DROP CONSTRAINT IF EXISTS "emails_kind_check";
--> statement-breakpoint
ALTER TABLE "ledger"."emails" ADD CONSTRAINT "emails_kind_check" CHECK ("kind" IN ('invoice', 'reminder', 'statement', 'estimate', 'other'));
--> statement-breakpoint
ALTER TABLE "ledger"."attachments" ADD COLUMN IF NOT EXISTS "send_with_email" boolean NOT NULL DEFAULT false;
--> statement-breakpoint
ALTER TABLE "ledger"."attachments" DROP CONSTRAINT IF EXISTS "attachments_entity_type_check";
--> statement-breakpoint
ALTER TABLE "ledger"."attachments" ADD CONSTRAINT "attachments_entity_type_check" CHECK ("entity_type" IN ('bill', 'expense', 'invoice', 'estimate', 'bank_import', 'settings'));
--> statement-breakpoint
ALTER TABLE "ledger"."number_sequences" DROP CONSTRAINT IF EXISTS "number_sequences_doc_type_check";
--> statement-breakpoint
ALTER TABLE "ledger"."number_sequences" ADD CONSTRAINT "number_sequences_doc_type_check"
  CHECK ("doc_type" IN ('invoice', 'credit_note', 'journal', 'bill', 'payment', 'expense', 'vendor_credit', 'bill_payment', 'reimbursement_payment', 'estimate'));
--> statement-breakpoint
INSERT INTO "ledger"."number_sequences" ("org_id", "doc_type", "prefix", "next_value", "pad")
SELECT s."org_id", 'estimate', 'EST-', 1001, 0
  FROM (SELECT DISTINCT "org_id" FROM "ledger"."number_sequences") s
ON CONFLICT DO NOTHING;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ledger"."estimates" (
  "id"             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id"         uuid NOT NULL REFERENCES "core"."organization"("id") ON DELETE CASCADE,
  "number"         text,
  "status"         text NOT NULL DEFAULT 'draft' CHECK ("status" IN ('draft', 'sent', 'accepted', 'declined', 'invoiced')),
  "customer_id"    uuid NOT NULL REFERENCES "core"."customers"("id"),
  "issue_date"     date NOT NULL,
  "expires_on"     date,
  "po_number"      text,
  "memo"           text,
  "internal_note"  text,
  "currency"       text NOT NULL DEFAULT 'USD' CHECK ("currency" ~ '^[A-Z]{3}$'),
  "subtotal_cents" "ledger"."cents" NOT NULL DEFAULT 0,
  "tax_cents"      "ledger"."cents" NOT NULL DEFAULT 0,
  "total_cents"    "ledger"."cents" NOT NULL DEFAULT 0,
  "sent_at"        timestamptz,
  "sent_by"        uuid REFERENCES "core"."user"("id") ON DELETE SET NULL,
  "send_count"     int NOT NULL DEFAULT 0 CHECK ("send_count" >= 0),
  "decided_at"     timestamptz,
  "decided_name"   text CHECK ("decided_name" IS NULL OR length("decided_name") <= 200),
  "decided_note"   text CHECK ("decided_note" IS NULL OR length("decided_note") <= 2000),
  "decided_by"     uuid REFERENCES "core"."user"("id") ON DELETE SET NULL,
  "invoice_id"     uuid,
  "invoiced_at"    timestamptz,
  "deleted_at"     timestamptz,
  "version"        int NOT NULL DEFAULT 1,
  "is_sample"      boolean NOT NULL DEFAULT false,
  "created_by"     uuid REFERENCES "core"."user"("id") ON DELETE SET NULL,
  "updated_by"     uuid REFERENCES "core"."user"("id") ON DELETE SET NULL,
  "created_at"     timestamptz NOT NULL DEFAULT now(),
  "updated_at"     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "estimates_org_id_id_key" UNIQUE ("org_id", "id"),
  CONSTRAINT "estimates_number_check" CHECK ("number" IS NOT NULL OR "status" = 'draft'),
  CONSTRAINT "estimates_total_check" CHECK ("total_cents" = "subtotal_cents" + "tax_cents"),
  CONSTRAINT "estimates_expires_check" CHECK ("expires_on" IS NULL OR "expires_on" >= "issue_date"),
  CONSTRAINT "estimates_invoiced_check" CHECK (("status" = 'invoiced') = ("invoice_id" IS NOT NULL)),
  CONSTRAINT "estimates_invoice_fkey" FOREIGN KEY ("org_id", "invoice_id") REFERENCES "ledger"."invoices" ("org_id", "id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ledger"."estimate_lines" (
  "id"              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id"          uuid NOT NULL REFERENCES "core"."organization"("id") ON DELETE CASCADE,
  "estimate_id"     uuid NOT NULL,
  "position"        int NOT NULL DEFAULT 0,
  "item_id"         uuid,
  "description"     text NOT NULL DEFAULT '',
  "quantity"        "ledger"."qty" NOT NULL DEFAULT 1,
  "unit_price"      "ledger"."price" NOT NULL DEFAULT 0,
  "amount_cents"    "ledger"."cents" NOT NULL,
  "account_id"      uuid NOT NULL,
  "tax_rate_id"     uuid,
  "rate_millionths" int CHECK ("rate_millionths" IS NULL OR "rate_millionths" BETWEEN 0 AND 250000),
  "tax_cents"       "ledger"."cents" NOT NULL DEFAULT 0,
  "created_at"      timestamptz NOT NULL DEFAULT now(),
  "updated_at"      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "estimate_lines_org_id_id_key" UNIQUE ("org_id", "id"),
  CONSTRAINT "estimate_lines_rate_check" CHECK (("tax_rate_id" IS NULL) = ("rate_millionths" IS NULL)),
  CONSTRAINT "estimate_lines_estimate_id_fkey" FOREIGN KEY ("org_id", "estimate_id") REFERENCES "ledger"."estimates" ("org_id", "id") ON DELETE CASCADE,
  CONSTRAINT "estimate_lines_item_id_fkey" FOREIGN KEY ("org_id", "item_id") REFERENCES "ledger"."items" ("org_id", "id"),
  CONSTRAINT "estimate_lines_account_id_fkey" FOREIGN KEY ("org_id", "account_id") REFERENCES "ledger"."accounts" ("org_id", "id"),
  CONSTRAINT "estimate_lines_tax_rate_id_fkey" FOREIGN KEY ("org_id", "tax_rate_id") REFERENCES "ledger"."tax_rates" ("org_id", "id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ledger"."estimate_links" (
  "id"             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id"         uuid NOT NULL REFERENCES "core"."organization"("id") ON DELETE CASCADE,
  "estimate_id"    uuid NOT NULL,
  "token_hash"     text NOT NULL UNIQUE CHECK ("token_hash" ~ '^[0-9a-f]{64}$'),
  "token_prefix"   text NOT NULL,
  "expires_at"     timestamptz NOT NULL,
  "last_viewed_at" timestamptz,
  "revoked_at"     timestamptz,
  "created_at"     timestamptz NOT NULL DEFAULT now(),
  "updated_at"     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "estimate_links_org_id_id_key" UNIQUE ("org_id", "id"),
  CONSTRAINT "estimate_links_estimate_id_fkey" FOREIGN KEY ("org_id", "estimate_id") REFERENCES "ledger"."estimates" ("org_id", "id") ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "estimates_number_key" ON "ledger"."estimates" ("org_id", lower("number")) WHERE "number" IS NOT NULL AND "deleted_at" IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "estimates_invoice_key" ON "ledger"."estimates" ("org_id", "invoice_id") WHERE "invoice_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "estimates_status_idx" ON "ledger"."estimates" ("org_id", "status", "issue_date" DESC) WHERE "deleted_at" IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "estimates_customer_idx" ON "ledger"."estimates" ("org_id", "customer_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "estimate_lines_estimate_idx" ON "ledger"."estimate_lines" ("org_id", "estimate_id", "position");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "estimate_links_estimate_idx" ON "ledger"."estimate_links" ("org_id", "estimate_id");
--> statement-breakpoint
DROP TRIGGER IF EXISTS "estimates_party_org" ON "ledger"."estimates";
--> statement-breakpoint
CREATE TRIGGER "estimates_party_org" BEFORE INSERT OR UPDATE OF "customer_id" ON "ledger"."estimates"
  FOR EACH ROW EXECUTE FUNCTION "ledger"."guard_party_org"('customer_id');
--> statement-breakpoint
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['estimates', 'estimate_lines', 'estimate_links'] LOOP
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
    GRANT SELECT, INSERT, UPDATE, DELETE ON "ledger"."estimates", "ledger"."estimate_lines", "ledger"."estimate_links" TO ledger_app;
  END IF;
EXCEPTION
  WHEN insufficient_privilege THEN
    RAISE NOTICE 'ledger 0014: skipped GRANT on the estimate tables (not allowed for %).', current_user;
END $$;
