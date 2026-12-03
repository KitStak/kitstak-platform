/*
 * 0009_ledger_close: Phase 7, month end close (docs/ledger/SPEC.md 4.10, 4.11, 5.7, 13 "7. Close").
 *
 * 1. A closed month locks its documents (KL003, message month_closed:YYYY-MM), checking the OLD and
 *    the NEW date of every row: a document that has posted and is dated in a closed month refuses an
 *    insert, a delete, and any change to its money fields (amounts, dates, customer or vendor, the
 *    account it touches, a void, a removal), and every line row of such a document is frozen.
 *    Derived fields stay writable, so a November payment still marks an October invoice paid
 *    (`applied_cents`, `balance_cents`, `status`, reminder and dispute fields, a later deposit).
 *    A document that has not posted (a draft invoice or bill, an expense not approved, a write off
 *    waiting for approval) is free on both sides: it posts nothing until it is sent or approved, and
 *    that posting is refused by the journal trigger of 0000. The purge switch and the org cascade
 *    still pass, as on the journal.
 * 2. Months close in order and only the latest closed month reopens (KL010): a month is refused
 *    `closed` while an earlier month row is open, and refused `open` again while a later month is
 *    closed. The domain also checks every month from the first one with books.
 * 3. An accrual can be replaced when a reopened month closes again (`replaced_at`, `replaced_by`):
 *    at most one live accrual per month.
 * 4. Close tasks are made from the template once per month (`close_tasks_template_month_key`), and
 *    listed fast by owner and due date.
 * 5. `ledger.closed_month_of(org, date)`: the closed month a date falls in, or null.
 *
 * Person columns are ON DELETE SET NULL like every other. Safe to run again.
 */
CREATE OR REPLACE FUNCTION "ledger"."closed_month_of"(p_org uuid, p_date date) RETURNS date LANGUAGE sql STABLE AS $$
  SELECT p."period_month" FROM "ledger"."periods" p
   WHERE p."org_id" = p_org AND p."status" = 'closed' AND p."period_month" = date_trunc('month', p_date)::date
   LIMIT 1
$$;
--> statement-breakpoint
-- A header row. TG_ARGV: [0] the date column, [1] the statuses that have not posted (comma list, or
-- empty when every row has posted), [2..] the money columns.
CREATE OR REPLACE FUNCTION "ledger"."guard_closed_document"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_date_col text := TG_ARGV[0];
  v_unposted text[] := string_to_array(NULLIF(TG_ARGV[1], ''), ',');
  v_old jsonb;
  v_new jsonb;
  v_changed boolean := false;
  v_old_posted boolean := false;
  v_new_posted boolean := false;
  v_org uuid;
  v_month date;
  i int;
BEGIN
  IF current_setting('ledger.allow_purge', true) = 'on' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM "core"."organization" WHERE "id" = OLD."org_id") THEN
    RETURN OLD;
  END IF;
  IF TG_OP <> 'INSERT' THEN
    v_old := to_jsonb(OLD);
    v_old_posted := v_unposted IS NULL OR NOT ((v_old ->> 'status') = ANY (v_unposted));
  END IF;
  IF TG_OP <> 'DELETE' THEN
    v_new := to_jsonb(NEW);
    v_new_posted := v_unposted IS NULL OR NOT ((v_new ->> 'status') = ANY (v_unposted));
  END IF;
  IF TG_OP = 'UPDATE' THEN
    FOR i IN 2 .. TG_NARGS - 1 LOOP
      IF (v_old -> TG_ARGV[i]) IS DISTINCT FROM (v_new -> TG_ARGV[i]) THEN
        v_changed := true;
        EXIT;
      END IF;
    END LOOP;
    -- A row that posts now (draft to sent, waiting to approved) counts as a change on its new date.
    IF NOT v_old_posted AND v_new_posted THEN
      v_changed := true;
    END IF;
    IF NOT v_changed THEN
      RETURN NEW;
    END IF;
  END IF;
  v_org := COALESCE(NEW."org_id", OLD."org_id");
  IF v_old_posted THEN
    v_month := "ledger"."closed_month_of"(v_org, (v_old ->> v_date_col)::date);
    IF v_month IS NOT NULL THEN
      RAISE EXCEPTION 'month_closed:%', to_char(v_month, 'YYYY-MM') USING ERRCODE = 'KL003', DETAIL = format('ledger.%s %s dated in a closed month', TG_TABLE_NAME, lower(TG_OP));
    END IF;
  END IF;
  IF v_new_posted THEN
    v_month := "ledger"."closed_month_of"(v_org, (v_new ->> v_date_col)::date);
    IF v_month IS NOT NULL THEN
      RAISE EXCEPTION 'month_closed:%', to_char(v_month, 'YYYY-MM') USING ERRCODE = 'KL003', DETAIL = format('ledger.%s %s dated in a closed month', TG_TABLE_NAME, lower(TG_OP));
    END IF;
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$;
--> statement-breakpoint
-- A line row. TG_ARGV: [0] the parent table, [1] the parent id column on the line, [2] the parent
-- date column, [3] the statuses of the parent that have not posted (comma list). Every line of a
-- posted parent dated in a closed month is frozen: insert, update and delete.
CREATE OR REPLACE FUNCTION "ledger"."guard_closed_document_line"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_unposted text[] := string_to_array(NULLIF(TG_ARGV[3], ''), ',');
  v_parent uuid;
  v_ids uuid[];
  v_status text;
  v_date date;
  v_month date;
BEGIN
  IF current_setting('ledger.allow_purge', true) = 'on' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM "core"."organization" WHERE "id" = OLD."org_id") THEN
    RETURN OLD;
  END IF;
  IF TG_OP <> 'INSERT' THEN
    v_ids := array_append(v_ids, (to_jsonb(OLD) ->> TG_ARGV[1])::uuid);
  END IF;
  IF TG_OP <> 'DELETE' THEN
    v_ids := array_append(v_ids, (to_jsonb(NEW) ->> TG_ARGV[1])::uuid);
  END IF;
  FOREACH v_parent IN ARRAY v_ids LOOP
    CONTINUE WHEN v_parent IS NULL;
    EXECUTE format('SELECT "status", %I FROM "ledger".%I WHERE "id" = $1', TG_ARGV[2], TG_ARGV[0]) INTO v_status, v_date USING v_parent;
    CONTINUE WHEN v_status IS NULL OR (v_unposted IS NOT NULL AND v_status = ANY (v_unposted));
    v_month := "ledger"."closed_month_of"(COALESCE(NEW."org_id", OLD."org_id"), v_date);
    IF v_month IS NOT NULL THEN
      RAISE EXCEPTION 'month_closed:%', to_char(v_month, 'YYYY-MM') USING ERRCODE = 'KL003', DETAIL = format('ledger.%s %s on a document dated in a closed month', TG_TABLE_NAME, lower(TG_OP));
    END IF;
  END LOOP;
  RETURN COALESCE(NEW, OLD);
END $$;
--> statement-breakpoint
DO $$
DECLARE
  spec text[];
  specs text[][] := ARRAY[
    -- table, date column, unposted statuses, money columns (padded with the date column)
    ARRAY['invoices', 'issue_date', 'draft', 'kind', 'customer_id', 'issue_date', 'due_date', 'currency', 'subtotal_cents', 'tax_cents', 'total_cents', 'credit_for_invoice_id', 'voided_at'],
    ARRAY['payments', 'received_on', '', 'kind', 'customer_id', 'received_on', 'amount_cents', 'deposit_to_account_id', 'refund_of_payment_id', 'refund_of_credit_note_id', 'received_on', 'received_on', 'received_on'],
    ARRAY['payment_applications', 'applied_on', '', 'payment_id', 'credit_note_id', 'invoice_id', 'amount_cents', 'applied_on', 'removed_at', 'applied_on', 'applied_on', 'applied_on', 'applied_on'],
    ARRAY['write_offs', 'write_off_date', 'waiting_approval', 'invoice_id', 'write_off_date', 'amount_cents', 'account_id', 'reversed_at', 'write_off_date', 'write_off_date', 'write_off_date', 'write_off_date', 'write_off_date'],
    ARRAY['deposits', 'deposited_on', '', 'bank_account_id', 'deposited_on', 'total_cents', 'fee_cents', 'fee_account_id', 'deposited_on', 'deposited_on', 'deposited_on', 'deposited_on', 'deposited_on'],
    ARRAY['bills', 'bill_date', 'draft', 'kind', 'vendor_id', 'bill_date', 'due_date', 'currency', 'total_cents', 'voided_at', 'bill_date', 'bill_date', 'bill_date'],
    ARRAY['bill_payments', 'paid_on', '', 'vendor_id', 'paid_on', 'account_id', 'amount_cents', 'voided_at', 'paid_on', 'paid_on', 'paid_on', 'paid_on', 'paid_on'],
    ARRAY['bill_payment_applications', 'applied_on', '', 'bill_payment_id', 'vendor_credit_id', 'bill_id', 'amount_cents', 'applied_on', 'removed_at', 'applied_on', 'applied_on', 'applied_on', 'applied_on'],
    ARRAY['expenses', 'spent_on', 'draft,submitted,rejected', 'kind', 'spent_on', 'submitted_by', 'paid_from_account_id', 'amount_cents', 'voided_at', 'spent_on', 'spent_on', 'spent_on', 'spent_on'],
    ARRAY['reimbursement_payments', 'paid_on', '', 'paid_on', 'account_id', 'amount_cents', 'voided_at', 'paid_on', 'paid_on', 'paid_on', 'paid_on', 'paid_on', 'paid_on'],
    ARRAY['transfers', 'transferred_on', '', 'from_account_id', 'to_account_id', 'transferred_on', 'amount_cents', 'voided_at', 'transferred_on', 'transferred_on', 'transferred_on', 'transferred_on', 'transferred_on']
  ];
  args text;
BEGIN
  FOREACH spec SLICE 1 IN ARRAY specs LOOP
    SELECT string_agg(quote_literal(x), ', ') INTO args FROM unnest(spec[2:array_length(spec, 1)]) AS x;
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON "ledger".%I', spec[1] || '_closed_month', spec[1]);
    EXECUTE format('CREATE TRIGGER %I BEFORE INSERT OR UPDATE OR DELETE ON "ledger".%I FOR EACH ROW EXECUTE FUNCTION "ledger"."guard_closed_document"(%s)',
      spec[1] || '_closed_month', spec[1], args);
  END LOOP;
END $$;
--> statement-breakpoint
DO $$
DECLARE
  spec text[];
  specs text[][] := ARRAY[
    ARRAY['invoice_lines', 'invoices', 'invoice_id', 'issue_date', 'draft'],
    ARRAY['bill_lines', 'bills', 'bill_id', 'bill_date', 'draft'],
    ARRAY['expense_lines', 'expenses', 'expense_id', 'spent_on', 'draft,submitted,rejected']
  ];
BEGIN
  FOREACH spec SLICE 1 IN ARRAY specs LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON "ledger".%I', spec[1] || '_closed_month', spec[1]);
    EXECUTE format('CREATE TRIGGER %I BEFORE INSERT OR UPDATE OR DELETE ON "ledger".%I FOR EACH ROW EXECUTE FUNCTION "ledger"."guard_closed_document_line"(%L, %L, %L, %L)',
      spec[1] || '_closed_month', spec[1], spec[2], spec[3], spec[4], spec[5]);
  END LOOP;
END $$;
--> statement-breakpoint
-- Months close in order; only the latest closed month reopens (KL010).
CREATE OR REPLACE FUNCTION "ledger"."guard_period_order"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_other date;
BEGIN
  IF current_setting('ledger.allow_purge', true) = 'on' THEN
    RETURN NEW;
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
CREATE TRIGGER "periods_order" BEFORE INSERT OR UPDATE OF "status" ON "ledger"."periods"
  FOR EACH ROW EXECUTE FUNCTION "ledger"."guard_period_order"();
--> statement-breakpoint
ALTER TABLE "ledger"."accruals" ADD COLUMN IF NOT EXISTS "replaced_at" timestamptz;
--> statement-breakpoint
ALTER TABLE "ledger"."accruals" ADD COLUMN IF NOT EXISTS "replaced_by" uuid REFERENCES "core"."user"("id") ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE "ledger"."accruals" ADD COLUMN IF NOT EXISTS "note" text;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "accruals_live_month_key" ON "ledger"."accruals" ("org_id", "period_month") WHERE "replaced_at" IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "close_tasks_template_month_key" ON "ledger"."close_tasks" ("org_id", "period_month", "template_id") WHERE "template_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "close_tasks_owner_due_idx" ON "ledger"."close_tasks" ("org_id", "owner_id", "due_date") WHERE "done_at" IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "close_task_templates_order_idx" ON "ledger"."close_task_templates" ("org_id", "position") WHERE "active";
