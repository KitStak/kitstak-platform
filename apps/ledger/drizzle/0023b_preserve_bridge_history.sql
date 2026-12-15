-- 0024 is already applied on some workspaces and hash-locked. On upgrade
-- preserve retired notes in full before 0024 validates the live inbox.
SET LOCAL lock_timeout = '3s';
--> statement-breakpoint
DO $archive$
BEGIN
  LOCK TABLE ledger.bridge_events IN SHARE ROW EXCLUSIVE MODE;
  IF EXISTS (SELECT FROM ledger.bridge_events WHERE kind IN
      ('crew_hours_approved','pulse_month_changed','pm_program_changed')) THEN
    CREATE TABLE ledger.retired_bridge_events (
      LIKE ledger.bridge_events INCLUDING DEFAULTS,
      PRIMARY KEY(id),
      FOREIGN KEY(org_id) REFERENCES core.organization(id) ON DELETE CASCADE
    );
    ALTER TABLE ledger.retired_bridge_events ENABLE ROW LEVEL SECURITY;
    REVOKE ALL ON ledger.retired_bridge_events FROM PUBLIC;
    IF EXISTS (SELECT FROM pg_roles WHERE rolname='ledger_app') THEN
      REVOKE ALL ON ledger.retired_bridge_events FROM ledger_app;
    END IF;
    WITH moved AS (
      DELETE FROM ledger.bridge_events WHERE kind IN
        ('crew_hours_approved','pulse_month_changed','pm_program_changed') RETURNING *
    )
    INSERT INTO ledger.retired_bridge_events SELECT * FROM moved;
  END IF;
  -- Prevent a retired type returning between this commit and 0024.
  ALTER TABLE ledger.bridge_events DROP CONSTRAINT bridge_events_kind_check,
    ADD CONSTRAINT bridge_events_kind_check CHECK (kind IN ('wms_bill_sent','wms_bill_changed'));
END
$archive$;
