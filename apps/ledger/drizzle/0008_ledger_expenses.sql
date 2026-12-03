/*
 * 0007_ledger_expenses: Phase 5, expenses (docs/ledger/SPEC.md 4.8, 5.5, 13 "5. Expenses").
 *
 * 1. Numbers for reimbursement payments (RP-1001): one more `number_sequences` document type, made
 *    now for every workspace that already has its sequences (new ones get it from the app's defaults).
 * 2. An approved expense can be voided (a mistake, nothing paid back yet): status `void`, with
 *    `voided_at`, `voided_by` and a reason. Its entry is reversed on its own date.
 * 3. A rejected expense keeps who turned it down and when (`rejected_at`, `rejected_by`), next to
 *    the note it already had.
 * 4. A reimbursement payment can be voided (recorded by mistake): `voided_at`, `voided_by`,
 *    `void_reason`. The expenses it paid go back to approved and its entry is reversed.
 * 5. Indexes: expenses by approver and status (the approval queue), by reimbursement payment, and
 *    reimbursement payments by date.
 *
 * Person columns are ON DELETE SET NULL like every other. Safe to run again.
 */
ALTER TABLE "ledger"."number_sequences" DROP CONSTRAINT IF EXISTS "number_sequences_doc_type_check";
--> statement-breakpoint
ALTER TABLE "ledger"."number_sequences" ADD CONSTRAINT "number_sequences_doc_type_check"
  CHECK ("doc_type" IN ('invoice', 'credit_note', 'journal', 'bill', 'payment', 'expense', 'vendor_credit', 'bill_payment', 'reimbursement_payment'));
--> statement-breakpoint
INSERT INTO "ledger"."number_sequences" ("org_id", "doc_type", "prefix", "next_value", "pad")
SELECT s."org_id", 'reimbursement_payment', 'RP-', 1001, 0
  FROM (SELECT DISTINCT "org_id" FROM "ledger"."number_sequences") s
ON CONFLICT DO NOTHING;
--> statement-breakpoint
ALTER TABLE "ledger"."expenses" DROP CONSTRAINT IF EXISTS "expenses_status_check";
--> statement-breakpoint
ALTER TABLE "ledger"."expenses" ADD CONSTRAINT "expenses_status_check"
  CHECK ("status" IN ('draft', 'submitted', 'approved', 'rejected', 'paid', 'void'));
--> statement-breakpoint
ALTER TABLE "ledger"."expenses" ADD COLUMN IF NOT EXISTS "voided_at" timestamptz;
--> statement-breakpoint
ALTER TABLE "ledger"."expenses" ADD COLUMN IF NOT EXISTS "voided_by" uuid REFERENCES "core"."user"("id") ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE "ledger"."expenses" ADD COLUMN IF NOT EXISTS "void_reason" text;
--> statement-breakpoint
ALTER TABLE "ledger"."expenses" ADD COLUMN IF NOT EXISTS "rejected_at" timestamptz;
--> statement-breakpoint
ALTER TABLE "ledger"."expenses" ADD COLUMN IF NOT EXISTS "rejected_by" uuid REFERENCES "core"."user"("id") ON DELETE SET NULL;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'expenses_void_reason_check') THEN
    ALTER TABLE "ledger"."expenses" ADD CONSTRAINT "expenses_void_reason_check"
      CHECK ("status" <> 'void' OR ("void_reason" IS NOT NULL AND btrim("void_reason") <> ''));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'expenses_reject_note_check') THEN
    ALTER TABLE "ledger"."expenses" ADD CONSTRAINT "expenses_reject_note_check"
      CHECK ("status" <> 'rejected' OR ("rejected_note" IS NOT NULL AND btrim("rejected_note") <> ''));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'expenses_paid_payment_check') THEN
    ALTER TABLE "ledger"."expenses" ADD CONSTRAINT "expenses_paid_payment_check"
      CHECK (("status" = 'paid') = ("reimbursement_payment_id" IS NOT NULL));
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE "ledger"."reimbursement_payments" ADD COLUMN IF NOT EXISTS "voided_at" timestamptz;
--> statement-breakpoint
ALTER TABLE "ledger"."reimbursement_payments" ADD COLUMN IF NOT EXISTS "voided_by" uuid REFERENCES "core"."user"("id") ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE "ledger"."reimbursement_payments" ADD COLUMN IF NOT EXISTS "void_reason" text;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'reimbursement_payments_void_reason_check') THEN
    ALTER TABLE "ledger"."reimbursement_payments" ADD CONSTRAINT "reimbursement_payments_void_reason_check"
      CHECK ("voided_at" IS NULL OR ("void_reason" IS NOT NULL AND btrim("void_reason") <> ''));
  END IF;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "expenses_approver_idx" ON "ledger"."expenses" ("org_id", "approver_id", "status") WHERE "deleted_at" IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "expenses_reimbursement_payment_idx" ON "ledger"."expenses" ("org_id", "reimbursement_payment_id") WHERE "reimbursement_payment_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "reimbursement_payments_paid_on_idx" ON "ledger"."reimbursement_payments" ("org_id", "paid_on");
