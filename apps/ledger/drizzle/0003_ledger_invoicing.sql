/*
 * 0003_ledger_invoicing: Phase 2 (docs/ledger/SPEC.md 4.5.8, 13 row 2).
 *
 * `ledger.emails` keeps what was sent, so a person (and the outbox in local dev, where no mail
 * leaves the machine) can see the message and the files that went with it:
 *   body_text    the plain text of the message
 *   attachments  [{ filename, contentType, sizeBytes }] of the files attached (never the bytes:
 *                the invoice PDF is made again from stored rows, the same every time)
 *   provider     'resend' when it went through Resend, 'outbox' when it was kept on this machine
 *   attempts     tries so far
 *
 * No person column is added, so the append only exception of 0002 is unchanged. Safe to run again.
 */
ALTER TABLE "ledger"."emails" ADD COLUMN IF NOT EXISTS "body_text" text;
--> statement-breakpoint
ALTER TABLE "ledger"."emails" ADD COLUMN IF NOT EXISTS "attachments" jsonb NOT NULL DEFAULT '[]'::jsonb;
--> statement-breakpoint
ALTER TABLE "ledger"."emails" ADD COLUMN IF NOT EXISTS "provider" text;
--> statement-breakpoint
ALTER TABLE "ledger"."emails" ADD COLUMN IF NOT EXISTS "attempts" int NOT NULL DEFAULT 0;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'emails_provider_check' AND conrelid = '"ledger"."emails"'::regclass) THEN
    ALTER TABLE "ledger"."emails" ADD CONSTRAINT "emails_provider_check" CHECK ("provider" IS NULL OR "provider" IN ('resend', 'outbox'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'emails_attachments_check' AND conrelid = '"ledger"."emails"'::regclass) THEN
    ALTER TABLE "ledger"."emails" ADD CONSTRAINT "emails_attachments_check" CHECK (jsonb_typeof("attachments") = 'array');
  END IF;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "emails_entity_idx" ON "ledger"."emails" ("org_id", "entity_type", "entity_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "emails_queued_idx" ON "ledger"."emails" ("created_at") WHERE "status" = 'queued';
