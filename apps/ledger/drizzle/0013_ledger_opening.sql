/*
 * 0012_ledger_opening: Phase 10, the opening from QuickBooks or a spreadsheet (docs/ledger/SPEC.md
 * 7.2) and the audit log screen (4.12).
 *
 * 1. `periods.before_ledger`: the month of the opening date, closed when the opening is finished.
 *    It covers itself and every month before it: `ledger.closed_month_of` returns the month of any
 *    date on or before it, so the journal (entries and lines) and every document refuse a change
 *    dated there (KL003), with no period row needed for the earlier months.
 * 2. The journal stamp triggers of 0000 and 0004 now ask `ledger.closed_month_of`, so the journal
 *    and the documents read one rule.
 * 3. A Before Ledger month never reopens (KL010, `reopen_order:before_ledger`), whoever asks.
 * 4. The audit log reads by area (the verb before the dot) and date: an index on that.
 *
 * No money column changes. The purge switch still passes. Safe to run again.
 */
ALTER TABLE "ledger"."periods" ADD COLUMN IF NOT EXISTS "before_ledger" boolean NOT NULL DEFAULT false;
--> statement-breakpoint
ALTER TABLE "ledger"."periods" DROP CONSTRAINT IF EXISTS "periods_before_ledger_closed_check";
--> statement-breakpoint
ALTER TABLE "ledger"."periods" ADD CONSTRAINT "periods_before_ledger_closed_check" CHECK (NOT "before_ledger" OR "status" = 'closed');
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "periods_one_before_ledger_key" ON "ledger"."periods" ("org_id") WHERE "before_ledger";
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "ledger"."closed_month_of"(p_org uuid, p_date date) RETURNS date LANGUAGE sql STABLE AS $$
  SELECT COALESCE(
    (SELECT p."period_month" FROM "ledger"."periods" p
      WHERE p."org_id" = p_org AND p."status" = 'closed' AND p."period_month" = date_trunc('month', p_date)::date
      LIMIT 1),
    (SELECT date_trunc('month', p_date)::date FROM "ledger"."periods" p
      WHERE p."org_id" = p_org AND p."before_ledger" AND p."period_month" >= date_trunc('month', p_date)::date
      LIMIT 1)
  )
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "ledger"."journal_entries_before_insert"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  closed date;
BEGIN
  NEW."period_month" := date_trunc('month', NEW."entry_date")::date;
  IF current_setting('ledger.allow_purge', true) = 'on' THEN
    RETURN NEW;
  END IF;
  closed := "ledger"."closed_month_of"(NEW."org_id", NEW."entry_date");
  IF closed IS NOT NULL THEN
    RAISE EXCEPTION 'month_closed:%', to_char(closed, 'YYYY-MM') USING ERRCODE = 'KL003';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "ledger"."journal_lines_before_insert"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  closed date;
BEGIN
  SELECT e."entry_date", e."period_month" INTO NEW."entry_date", NEW."period_month"
    FROM "ledger"."journal_entries" e WHERE e."id" = NEW."entry_id" AND e."org_id" = NEW."org_id";
  IF current_setting('ledger.allow_purge', true) = 'on' THEN
    RETURN NEW;
  END IF;
  closed := "ledger"."closed_month_of"(NEW."org_id", NEW."entry_date");
  IF closed IS NOT NULL THEN
    RAISE EXCEPTION 'month_closed:%', to_char(closed, 'YYYY-MM') USING ERRCODE = 'KL003';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "ledger"."guard_period_order"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_other date;
BEGIN
  IF current_setting('ledger.allow_purge', true) = 'on' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD."before_ledger" AND (NEW."status" <> 'closed' OR NOT NEW."before_ledger") THEN
    RAISE EXCEPTION 'reopen_order:before_ledger % holds the books from before Ledger and never reopens', to_char(OLD."period_month", 'YYYY-MM') USING ERRCODE = 'KL010';
  END IF;
  IF NEW."status" = 'closed' AND (TG_OP = 'INSERT' OR OLD."status" = 'open') THEN
    SELECT p."period_month" INTO v_other FROM "ledger"."periods" p
     WHERE p."org_id" = NEW."org_id" AND p."status" = 'open' AND p."period_month" < NEW."period_month"
     ORDER BY p."period_month" LIMIT 1;
    IF v_other IS NOT NULL THEN
      RAISE EXCEPTION 'close_order:% is open, so % cannot close', to_char(v_other, 'YYYY-MM'), to_char(NEW."period_month", 'YYYY-MM') USING ERRCODE = 'KL010';
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD."status" = 'closed' AND NEW."status" = 'open' THEN
    SELECT p."period_month" INTO v_other FROM "ledger"."periods" p
     WHERE p."org_id" = NEW."org_id" AND p."status" = 'closed' AND p."period_month" > NEW."period_month"
     ORDER BY p."period_month" DESC LIMIT 1;
    IF v_other IS NOT NULL THEN
      RAISE EXCEPTION 'reopen_order:% is closed, so % cannot reopen', to_char(v_other, 'YYYY-MM'), to_char(NEW."period_month", 'YYYY-MM') USING ERRCODE = 'KL010';
    END IF;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "periods_order" ON "ledger"."periods";
--> statement-breakpoint
CREATE TRIGGER "periods_order" BEFORE INSERT OR UPDATE OF "status", "before_ledger" ON "ledger"."periods"
  FOR EACH ROW EXECUTE FUNCTION "ledger"."guard_period_order"();
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "activity_area_idx" ON "ledger"."activity" ("org_id", (split_part("verb", '.', 1)), "created_at" DESC);
