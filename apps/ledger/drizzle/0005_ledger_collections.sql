/*
 * 0005_ledger_collections: Phase 3 (docs/ledger/SPEC.md 4.6, 13 "3. Collections").
 *
 * 1. A refund names what it pays back: a customer's unapplied payment (refund_of_payment_id) or an
 *    open credit note (refund_of_credit_note_id). A received payment names neither; a refund names
 *    exactly one. Composite foreign keys keep both inside the workspace.
 * 2. A reminder is sent at most once per invoice and offset (4.6.2), whatever the day: the 0000
 *    key also held the day, so the same offset could go out again on a later day.
 * 3. One open dispute per invoice line (resolve it before opening another).
 * 4. Indexes for the live applications of a payment and for pending promises by date.
 *
 * No new table and no new person column. Safe to run again.
 */
ALTER TABLE "ledger"."payments" ADD COLUMN IF NOT EXISTS "refund_of_payment_id" uuid;
--> statement-breakpoint
ALTER TABLE "ledger"."payments" ADD COLUMN IF NOT EXISTS "refund_of_credit_note_id" uuid;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payments_refund_of_payment_fkey') THEN
    ALTER TABLE "ledger"."payments" ADD CONSTRAINT "payments_refund_of_payment_fkey"
      FOREIGN KEY ("org_id", "refund_of_payment_id") REFERENCES "ledger"."payments"("org_id", "id");
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payments_refund_of_credit_note_fkey') THEN
    ALTER TABLE "ledger"."payments" ADD CONSTRAINT "payments_refund_of_credit_note_fkey"
      FOREIGN KEY ("org_id", "refund_of_credit_note_id") REFERENCES "ledger"."invoices"("org_id", "id");
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payments_refund_source_check') THEN
    ALTER TABLE "ledger"."payments" ADD CONSTRAINT "payments_refund_source_check" CHECK (
      ("kind" = 'received' AND "refund_of_payment_id" IS NULL AND "refund_of_credit_note_id" IS NULL)
      OR ("kind" = 'refund' AND num_nonnulls("refund_of_payment_id", "refund_of_credit_note_id") = 1)
    );
  END IF;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "payments_refund_of_idx" ON "ledger"."payments" ("org_id", "refund_of_payment_id") WHERE "refund_of_payment_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "payments_refund_of_credit_note_idx" ON "ledger"."payments" ("org_id", "refund_of_credit_note_id") WHERE "refund_of_credit_note_id" IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "reminder_sends_offset_once_key" ON "ledger"."reminder_sends" ("org_id", "invoice_id", "rule_offset");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "disputes_one_open_per_line_key" ON "ledger"."disputes" ("org_id", "invoice_line_id") WHERE "status" = 'open';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "payment_applications_payment_live_idx" ON "ledger"."payment_applications" ("org_id", "payment_id") WHERE "removed_at" IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "payment_applications_credit_note_idx" ON "ledger"."payment_applications" ("org_id", "credit_note_id") WHERE "credit_note_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "promises_pending_idx" ON "ledger"."promises" ("org_id", "promised_date") WHERE "status" = 'pending';
