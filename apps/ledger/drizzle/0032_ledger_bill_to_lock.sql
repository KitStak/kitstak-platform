/*
 * 0032_ledger_bill_to_lock: the header copy of an issued invoice cannot be rewritten (DB-09, T-24).
 *
 * 0018 copies who an invoice is made out to (`bill_to_*`) when it is sent, marked as sent or
 * imported. Until now only the code kept that copy still: any UPDATE could change it, in an open or
 * a closed month. This trigger refuses a change to the copy of an invoice or credit note that is
 * past draft and already has one (KL011, message bill_to_locked).
 *
 * Still allowed: the first copy (a row with none yet, as the 0018 backfill and the import make),
 * a draft, and the one code path that takes new paper on purpose, `takeBillTo` (send, mark as sent,
 * edit and resend), which sets `ledger.retake_bill_to` for its own statement. The purge switch
 * passes, as on the journal.
 */
CREATE OR REPLACE FUNCTION "ledger"."keep_issued_bill_to"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."status" = 'draft' OR OLD."bill_to_name" IS NULL THEN RETURN NEW; END IF;
  IF current_setting('ledger.retake_bill_to', true) = 'on' OR current_setting('ledger.allow_purge', true) = 'on' THEN
    RETURN NEW;
  END IF;
  IF (NEW."bill_to_code", NEW."bill_to_name", NEW."bill_to_contact", NEW."bill_to_emails", NEW."bill_to_address")
     IS DISTINCT FROM
     (OLD."bill_to_code", OLD."bill_to_name", OLD."bill_to_contact", OLD."bill_to_emails", OLD."bill_to_address") THEN
    RAISE EXCEPTION 'bill_to_locked' USING ERRCODE = 'KL011',
      DETAIL = 'ledger.invoices: the customer header of an issued invoice does not change';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "keep_issued_bill_to" ON "ledger"."invoices";
--> statement-breakpoint
CREATE TRIGGER "keep_issued_bill_to"
BEFORE UPDATE OF "bill_to_code", "bill_to_name", "bill_to_contact", "bill_to_emails", "bill_to_address"
ON "ledger"."invoices"
FOR EACH ROW EXECUTE FUNCTION "ledger"."keep_issued_bill_to"();
