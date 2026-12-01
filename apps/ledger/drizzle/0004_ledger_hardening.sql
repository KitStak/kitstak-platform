/*
 * 0004_ledger_hardening: two holes in the journal guards found in the Phase 0 to 2 review.
 *
 * 1. A manual entry is reversed at most once. Only entries of source_type 'manual' are covered: an
 *    invoice that is edited or voided posts reversing entries of its own source type, each for a
 *    different entry, and is left alone.
 * 2. A closed month refuses new journal LINES too (KL003). 0000 checked the month on a new entry only,
 *    so a balanced pair of lines could still be added to an old entry of a closed month. The purge
 *    switch (ledger.allow_purge) still lets a wipe or a sample load through, and the balance check at
 *    commit is unchanged.
 *
 * Safe to run again.
 */
DO $$
DECLARE
  doubled int;
BEGIN
  SELECT count(*) INTO doubled FROM (
    SELECT 1 FROM "ledger"."journal_entries"
     WHERE "reverses_entry_id" IS NOT NULL AND "source_type" = 'manual'
     GROUP BY "org_id", "reverses_entry_id" HAVING count(*) > 1
  ) x;
  IF doubled > 0 THEN
    RAISE EXCEPTION 'ledger 0004: % manual entries are reversed more than once. Post an entry that undoes each extra reversal, then ask for help to run this again.', doubled;
  END IF;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "journal_entries_one_manual_reversal_key" ON "ledger"."journal_entries" ("org_id", "reverses_entry_id")
  WHERE "reverses_entry_id" IS NOT NULL AND "source_type" = 'manual';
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
  SELECT p."period_month" INTO closed
    FROM "ledger"."periods" p
   WHERE p."org_id" = NEW."org_id" AND p."status" = 'closed' AND p."period_month" = NEW."period_month"
   LIMIT 1;
  IF closed IS NOT NULL THEN
    RAISE EXCEPTION 'month_closed:%', to_char(closed, 'YYYY-MM') USING ERRCODE = 'KL003';
  END IF;
  RETURN NEW;
END $$;
