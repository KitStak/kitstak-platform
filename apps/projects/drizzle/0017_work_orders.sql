-- Work order facts on builds (Production tab, Work orders).
-- work_order_ref is the outside work order number. It is the persistent id that rolls builds up to
-- one work order: a split copies it, so a work order's ordered quantity is counted once (a split
-- lowers the original's planned qty to what it built). held is a real hold flag (status names such
-- as "On hold" still count). customer_due_on is the customer's target date, apart from build_date.
ALTER TABLE "pm"."builds" ADD COLUMN IF NOT EXISTS "work_order_ref" text;
--> statement-breakpoint
ALTER TABLE "pm"."builds" ADD COLUMN IF NOT EXISTS "held" boolean NOT NULL DEFAULT false;
--> statement-breakpoint
ALTER TABLE "pm"."builds" ADD COLUMN IF NOT EXISTS "hold_reason" text;
--> statement-breakpoint
ALTER TABLE "pm"."builds" ADD COLUMN IF NOT EXISTS "customer_due_on" date;
--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'builds_work_order_ref_check') THEN
  ALTER TABLE "pm"."builds" ADD CONSTRAINT "builds_work_order_ref_check"
    CHECK ("work_order_ref" IS NULL OR (length("work_order_ref") BETWEEN 1 AND 64 AND "work_order_ref" = btrim("work_order_ref"))); END IF; END $$;
--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'builds_hold_reason_check') THEN
  ALTER TABLE "pm"."builds" ADD CONSTRAINT "builds_hold_reason_check"
    CHECK ("hold_reason" IS NULL OR length("hold_reason") <= 500); END IF; END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "builds_program_work_order_idx" ON "pm"."builds" ("program_id", lower("work_order_ref"))
  WHERE "work_order_ref" IS NOT NULL;
