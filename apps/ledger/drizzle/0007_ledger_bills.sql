/*
 * 0006_ledger_bills: Phase 4, bills and payments (docs/ledger/SPEC.md 4.7, 13 "4. Bills and payments").
 *
 * 1. Numbers for vendor credits (VC-1001) and bill payments (BP-1001): two more document types in
 *    `number_sequences`, made now for every workspace that already has its sequences (new ones get
 *    them from the app's defaults on first read).
 * 2. A bill payment can be voided (a mistake): `voided_at`, `voided_by` and `void_reason`. Its
 *    applications are removed and its entry is reversed on its own date, so the bill is owed again.
 * 3. A bill sent back by its approver keeps who sent it back and when (`sent_back_at`, `sent_back_by`),
 *    and a bill approved on entry by the auto approve rule says so (`auto_approved`).
 * 4. Indexes for the applications of a bill payment and of a vendor credit.
 *
 * Person columns are ON DELETE SET NULL like every other. Safe to run again.
 */
ALTER TABLE "ledger"."number_sequences" DROP CONSTRAINT IF EXISTS "number_sequences_doc_type_check";
--> statement-breakpoint
ALTER TABLE "ledger"."number_sequences" ADD CONSTRAINT "number_sequences_doc_type_check"
  CHECK ("doc_type" IN ('invoice', 'credit_note', 'journal', 'bill', 'payment', 'expense', 'vendor_credit', 'bill_payment'));
--> statement-breakpoint
INSERT INTO "ledger"."number_sequences" ("org_id", "doc_type", "prefix", "next_value", "pad")
SELECT s."org_id", v.doc_type, v.prefix, 1001, 0
  FROM (SELECT DISTINCT "org_id" FROM "ledger"."number_sequences") s
 CROSS JOIN (VALUES ('vendor_credit', 'VC-'), ('bill_payment', 'BP-')) AS v(doc_type, prefix)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
ALTER TABLE "ledger"."bill_payments" ADD COLUMN IF NOT EXISTS "voided_at" timestamptz;
--> statement-breakpoint
ALTER TABLE "ledger"."bill_payments" ADD COLUMN IF NOT EXISTS "voided_by" uuid REFERENCES "core"."user"("id") ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE "ledger"."bill_payments" ADD COLUMN IF NOT EXISTS "void_reason" text;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bill_payments_void_reason_check') THEN
    ALTER TABLE "ledger"."bill_payments" ADD CONSTRAINT "bill_payments_void_reason_check"
      CHECK ("voided_at" IS NULL OR ("void_reason" IS NOT NULL AND btrim("void_reason") <> ''));
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE "ledger"."bills" ADD COLUMN IF NOT EXISTS "sent_back_at" timestamptz;
--> statement-breakpoint
ALTER TABLE "ledger"."bills" ADD COLUMN IF NOT EXISTS "sent_back_by" uuid REFERENCES "core"."user"("id") ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE "ledger"."bills" ADD COLUMN IF NOT EXISTS "auto_approved" boolean NOT NULL DEFAULT false;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bill_payment_applications_payment_idx" ON "ledger"."bill_payment_applications" ("org_id", "bill_payment_id") WHERE "bill_payment_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bill_payment_applications_credit_idx" ON "ledger"."bill_payment_applications" ("org_id", "vendor_credit_id") WHERE "vendor_credit_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bill_payments_vendor_idx" ON "ledger"."bill_payments" ("org_id", "vendor_id", "paid_on");
