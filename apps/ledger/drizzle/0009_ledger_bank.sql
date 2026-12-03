/*
 * 0008_ledger_bank: Phase 6, bank import and matching (docs/ledger/SPEC.md 4.9, 5.6, 13 "6. Bank").
 *
 * 1. A person confirms every match (KL008): a bank match row is refused at insert without the
 *    person who confirmed it (`confirmed_by`). Ledger suggests; it never confirms on its own.
 * 2. A bank line says `matched` exactly when it has live matches (KL009), checked at commit on the
 *    line and on its matches, so a line can never read matched with nothing behind it.
 * 3. One live match per record (a deposit, a payment, a bill payment...) across every line, except a
 *    transfer, which is matched once in each of its two accounts.
 * 4. Who decided a line and when (`decided_by`, `decided_at`): the person who matched it or said it
 *    is not ours.
 * 5. A transfer entered by mistake can be voided (`voided_at`, `voided_by`, `void_reason`); its
 *    entry is reversed on its own date.
 * 6. A reconciliation keeps who reopened it last and why (`reopened_at`, `reopened_by`,
 *    `reopen_reason`).
 * 7. Indexes: bank imports by account and date, live matches by record, rules in order.
 *
 * Person columns are ON DELETE SET NULL like every other. Safe to run again.
 */
CREATE OR REPLACE FUNCTION "ledger"."bank_match_needs_person"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."confirmed_by" IS NULL THEN
    RAISE EXCEPTION 'match_needs_person:a person confirms every bank match' USING ERRCODE = 'KL008';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "bank_matches_person" ON "ledger"."bank_matches";
--> statement-breakpoint
CREATE TRIGGER "bank_matches_person" BEFORE INSERT ON "ledger"."bank_matches"
  FOR EACH ROW EXECUTE FUNCTION "ledger"."bank_match_needs_person"();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "ledger"."check_bank_line_status"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_line uuid;
  v_status text;
  v_live int;
BEGIN
  IF TG_TABLE_NAME = 'bank_lines' THEN
    v_line := COALESCE(NEW."id", OLD."id");
  ELSE
    v_line := COALESCE(NEW."bank_line_id", OLD."bank_line_id");
  END IF;
  SELECT "status" INTO v_status FROM "ledger"."bank_lines" WHERE "id" = v_line;
  IF v_status IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT count(*) INTO v_live FROM "ledger"."bank_matches" WHERE "bank_line_id" = v_line AND "removed_at" IS NULL;
  IF (v_status = 'matched') <> (v_live > 0) THEN
    RAISE EXCEPTION 'line_status:bank line % reads % with % live matches', v_line, v_status, v_live USING ERRCODE = 'KL009';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "bank_lines_status" ON "ledger"."bank_lines";
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "bank_lines_status" AFTER INSERT OR UPDATE ON "ledger"."bank_lines"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "ledger"."check_bank_line_status"();
--> statement-breakpoint
DROP TRIGGER IF EXISTS "bank_matches_line_status" ON "ledger"."bank_matches";
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "bank_matches_line_status" AFTER INSERT OR UPDATE OR DELETE ON "ledger"."bank_matches"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "ledger"."check_bank_line_status"();
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "bank_matches_entity_live_key" ON "ledger"."bank_matches" ("org_id", "entity_type", "entity_id")
  WHERE "removed_at" IS NULL AND "entity_type" <> 'transfer';
--> statement-breakpoint
ALTER TABLE "ledger"."bank_lines" ADD COLUMN IF NOT EXISTS "decided_by" uuid REFERENCES "core"."user"("id") ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE "ledger"."bank_lines" ADD COLUMN IF NOT EXISTS "decided_at" timestamptz;
--> statement-breakpoint
ALTER TABLE "ledger"."transfers" ADD COLUMN IF NOT EXISTS "voided_at" timestamptz;
--> statement-breakpoint
ALTER TABLE "ledger"."transfers" ADD COLUMN IF NOT EXISTS "voided_by" uuid REFERENCES "core"."user"("id") ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE "ledger"."transfers" ADD COLUMN IF NOT EXISTS "void_reason" text;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'transfers_void_reason_check') THEN
    ALTER TABLE "ledger"."transfers" ADD CONSTRAINT "transfers_void_reason_check"
      CHECK ("voided_at" IS NULL OR ("void_reason" IS NOT NULL AND btrim("void_reason") <> ''));
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE "ledger"."reconciliations" ADD COLUMN IF NOT EXISTS "reopened_at" timestamptz;
--> statement-breakpoint
ALTER TABLE "ledger"."reconciliations" ADD COLUMN IF NOT EXISTS "reopened_by" uuid REFERENCES "core"."user"("id") ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE "ledger"."reconciliations" ADD COLUMN IF NOT EXISTS "reopen_reason" text;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bank_imports_account_idx" ON "ledger"."bank_imports" ("org_id", "bank_account_id", "created_at" DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bank_rules_order_idx" ON "ledger"."bank_rules" ("org_id", "position") WHERE "active";
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "transfers_date_idx" ON "ledger"."transfers" ("org_id", "transferred_on");
