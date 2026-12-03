/*
 * 0010_ledger_sync: Phase 8, QuickBooks Online sync (docs/ledger/SPEC.md 5.7 "Sync tables", 8).
 *
 * 1. `sync_objects` keeps what the worker needs to stay idempotent and to spot a change made in
 *    QuickBooks: `remote_hash` (the hash of the fields Ledger owns, read back from what QuickBooks
 *    accepted), `remote_extra` (more remote ids one Ledger record needs, like the zero amount
 *    Payment that applies a write off), a label and a date for the screens, and who chose "Keep
 *    QuickBooks and stop syncing this one" (`stopped_at`, `stopped_by`, `stop_note`).
 *    Several Ledger accounts may go to one QuickBooks account (Customer credits sit in Accounts
 *    Receivable there), so a remote id is unique per document only, not per account or item.
 * 2. `sync_queue.op_note`: why a row waits (plain words, shown on Settings, Accounting tool).
 * 3. `remote_changes` links to the Ledger record it is about (`local_type`, `local_id`), keeps the
 *    QuickBooks version it saw, a label, date and amount for the screens, and who decided
 *    (`decided_by`, `decided_at`, `brought_in_type`, `brought_in_id`). At most one open row per
 *    remote record and kind, so a webhook sent twice records once.
 * 4. `sync_remote_events`: QuickBooks webhook notifications land here first (signature checked in
 *    the route), and the tick reads each one a minute later, after Ledger's own push committed.
 * 5. `sync_parity`: each totals check against QuickBooks' trial balance for a month (8.6), the
 *    accounts that differ, and who asked.
 * 6. `sync_connections`: when the change feed was last read (`cdc_checked_at`), a company waiting
 *    for "Start fresh with this company" (`pending_realm_id`, `pending_company_name`, its tokens
 *    sealed like the others), and when the mapping was confirmed.
 *
 * Row level security: the new tables get `ledger_org_isolation` like every other. Person columns
 * are ON DELETE SET NULL. Safe to run again.
 */
ALTER TABLE "ledger"."sync_objects" ADD COLUMN IF NOT EXISTS "remote_hash" text;
--> statement-breakpoint
ALTER TABLE "ledger"."sync_objects" ADD COLUMN IF NOT EXISTS "remote_extra" jsonb NOT NULL DEFAULT '{}'::jsonb;
--> statement-breakpoint
ALTER TABLE "ledger"."sync_objects" ADD COLUMN IF NOT EXISTS "label" text;
--> statement-breakpoint
ALTER TABLE "ledger"."sync_objects" ADD COLUMN IF NOT EXISTS "doc_date" date;
--> statement-breakpoint
ALTER TABLE "ledger"."sync_objects" ADD COLUMN IF NOT EXISTS "stopped_at" timestamptz;
--> statement-breakpoint
ALTER TABLE "ledger"."sync_objects" ADD COLUMN IF NOT EXISTS "stopped_by" uuid REFERENCES "core"."user"("id") ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE "ledger"."sync_objects" ADD COLUMN IF NOT EXISTS "stop_note" text;
--> statement-breakpoint
ALTER TABLE "ledger"."sync_objects" DROP CONSTRAINT IF EXISTS "sync_objects_remote_key";
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "sync_objects_remote_doc_key" ON "ledger"."sync_objects" ("org_id", "provider", "remote_type", "remote_id")
  WHERE "remote_id" IS NOT NULL AND "local_type" NOT IN ('account', 'clearing_account', 'item', 'account_item', 'tax_item', 'bad_debt_item', 'clearing_item');
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sync_objects_remote_idx" ON "ledger"."sync_objects" ("org_id", "provider", "remote_type", "remote_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sync_objects_status_idx" ON "ledger"."sync_objects" ("org_id", "provider", "status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sync_objects_date_idx" ON "ledger"."sync_objects" ("org_id", "provider", "doc_date");
--> statement-breakpoint
ALTER TABLE "ledger"."sync_queue" ADD COLUMN IF NOT EXISTS "op_note" text;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sync_queue_org_due_idx" ON "ledger"."sync_queue" ("org_id", "provider", "next_try_at") WHERE "parked_at" IS NULL;
--> statement-breakpoint
ALTER TABLE "ledger"."remote_changes" ADD COLUMN IF NOT EXISTS "local_type" text;
--> statement-breakpoint
ALTER TABLE "ledger"."remote_changes" ADD COLUMN IF NOT EXISTS "local_id" uuid;
--> statement-breakpoint
ALTER TABLE "ledger"."remote_changes" ADD COLUMN IF NOT EXISTS "remote_sync_token" text;
--> statement-breakpoint
ALTER TABLE "ledger"."remote_changes" ADD COLUMN IF NOT EXISTS "label" text;
--> statement-breakpoint
ALTER TABLE "ledger"."remote_changes" ADD COLUMN IF NOT EXISTS "doc_date" date;
--> statement-breakpoint
ALTER TABLE "ledger"."remote_changes" ADD COLUMN IF NOT EXISTS "amount_cents" bigint;
--> statement-breakpoint
ALTER TABLE "ledger"."remote_changes" ADD COLUMN IF NOT EXISTS "decided_by" uuid REFERENCES "core"."user"("id") ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE "ledger"."remote_changes" ADD COLUMN IF NOT EXISTS "decided_at" timestamptz;
--> statement-breakpoint
ALTER TABLE "ledger"."remote_changes" ADD COLUMN IF NOT EXISTS "brought_in_type" text;
--> statement-breakpoint
ALTER TABLE "ledger"."remote_changes" ADD COLUMN IF NOT EXISTS "brought_in_id" uuid;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "remote_changes_open_key" ON "ledger"."remote_changes" ("org_id", "provider", "remote_type", "remote_id", "kind") WHERE "status" = 'open';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "remote_changes_status_idx" ON "ledger"."remote_changes" ("org_id", "provider", "status", "seen_at");
--> statement-breakpoint
ALTER TABLE "ledger"."sync_connections" ADD COLUMN IF NOT EXISTS "cdc_checked_at" timestamptz;
--> statement-breakpoint
ALTER TABLE "ledger"."sync_connections" ADD COLUMN IF NOT EXISTS "mapped_at" timestamptz;
--> statement-breakpoint
ALTER TABLE "ledger"."sync_connections" ADD COLUMN IF NOT EXISTS "pending_realm_id" text;
--> statement-breakpoint
ALTER TABLE "ledger"."sync_connections" ADD COLUMN IF NOT EXISTS "pending_company_name" text;
--> statement-breakpoint
ALTER TABLE "ledger"."sync_connections" ADD COLUMN IF NOT EXISTS "pending_tokens_enc" text;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sync_connections_realm_idx" ON "ledger"."sync_connections" ("provider", "realm_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ledger"."sync_remote_events" (
  "id"           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id"       uuid NOT NULL REFERENCES "core"."organization"("id") ON DELETE CASCADE,
  "provider"     text NOT NULL CHECK ("provider" IN ('qbo', 'xero')),
  "remote_type"  text NOT NULL,
  "remote_id"    text NOT NULL,
  "operation"    text NOT NULL CHECK ("operation" IN ('Create', 'Update', 'Delete', 'Void', 'Merge', 'Emailed')),
  "changed_at"   timestamptz,
  "received_at"  timestamptz NOT NULL DEFAULT now(),
  "processed_at" timestamptz,
  "attempts"     int NOT NULL DEFAULT 0,
  "last_error"   text,
  "created_at"   timestamptz NOT NULL DEFAULT now(),
  "updated_at"   timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "sync_remote_events_once_key" ON "ledger"."sync_remote_events" ("org_id", "provider", "remote_type", "remote_id", "operation", "changed_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sync_remote_events_waiting_idx" ON "ledger"."sync_remote_events" ("org_id", "received_at") WHERE "processed_at" IS NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ledger"."sync_parity" (
  "id"           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id"       uuid NOT NULL REFERENCES "core"."organization"("id") ON DELETE CASCADE,
  "provider"     text NOT NULL CHECK ("provider" IN ('qbo', 'xero')),
  "period_month" date NOT NULL CHECK (extract(day FROM "period_month") = 1),
  "checked_at"   timestamptz NOT NULL DEFAULT now(),
  "checked_by"   uuid REFERENCES "core"."user"("id") ON DELETE SET NULL,
  "matches"      boolean NOT NULL,
  "accounts"     int NOT NULL DEFAULT 0,
  "differences"  jsonb NOT NULL DEFAULT '[]'::jsonb,
  "error"        text,
  "created_at"   timestamptz NOT NULL DEFAULT now(),
  "updated_at"   timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sync_parity_month_idx" ON "ledger"."sync_parity" ("org_id", "provider", "period_month", "checked_at" DESC);
--> statement-breakpoint
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['sync_remote_events', 'sync_parity'] LOOP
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
    GRANT SELECT, INSERT, UPDATE, DELETE ON "ledger"."sync_remote_events", "ledger"."sync_parity" TO ledger_app;
  END IF;
EXCEPTION
  WHEN insufficient_privilege THEN
    RAISE NOTICE 'ledger 0010: skipped GRANT on the new sync tables (not allowed for %).', current_user;
END $$;
