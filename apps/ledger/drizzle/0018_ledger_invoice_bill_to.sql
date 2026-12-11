/*
 * 0018_ledger_invoice_bill_to: an issued invoice keeps who it was made out to (AF-32).
 *
 * The customer's name and billing address lived only on the customer (`core.customers`,
 * `ledger.customer_profiles`), so editing a customer later rewrote the header of every invoice
 * already sent: on screen, in the PDF, on the view link and in the email. Lines already keep their
 * own description and price; now the header does too.
 *
 * 1. `invoices.bill_to_code`, `bill_to_name`, `bill_to_contact`, `bill_to_address`: the customer
 *    code, name, invoice contact and billing address printed on the invoice, copied when it is sent,
 *    marked as sent or issued (`sendInTx`, the open invoices import). `bill_to_emails`: where the
 *    invoice was sent then. New mail (Resend, reminders) still goes to the customer's emails of today.
 *    `bill_to_name` set means the copy was taken; a draft has none and reads the customer live.
 * 2. Backfill: every invoice and credit note already past draft gets the copy from the customer as it
 *    is now, which is exactly what those invoices show today, so nothing visible changes and later
 *    customer edits stop rewriting them. Only rows with no copy yet, so running it again changes
 *    nothing.
 *
 * Nullable, no money column changes, so the closed month guard (KL003) is untouched. Safe to run again.
 */
ALTER TABLE "ledger"."invoices" ADD COLUMN IF NOT EXISTS "bill_to_code" text;
--> statement-breakpoint
ALTER TABLE "ledger"."invoices" ADD COLUMN IF NOT EXISTS "bill_to_name" text;
--> statement-breakpoint
ALTER TABLE "ledger"."invoices" ADD COLUMN IF NOT EXISTS "bill_to_contact" text;
--> statement-breakpoint
ALTER TABLE "ledger"."invoices" ADD COLUMN IF NOT EXISTS "bill_to_emails" text[];
--> statement-breakpoint
ALTER TABLE "ledger"."invoices" ADD COLUMN IF NOT EXISTS "bill_to_address" jsonb;
--> statement-breakpoint
UPDATE "ledger"."invoices" i
   SET "bill_to_code" = c."code",
       "bill_to_name" = c."name",
       "bill_to_contact" = p."billing_contact_name",
       "bill_to_emails" = coalesce(p."billing_emails", '{}'::text[]),
       "bill_to_address" = p."billing_address"
  FROM "core"."customers" c
  LEFT JOIN "ledger"."customer_profiles" p ON p."org_id" = c."org_id" AND p."customer_id" = c."id"
 WHERE c."id" = i."customer_id"
   AND c."org_id" = i."org_id"
   AND i."status" <> 'draft'
   AND i."bill_to_name" IS NULL;
