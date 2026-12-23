-- Ledger notifications move to the shared notification service (CORE-17, core 0066_notifications).
-- Needs core.notification_items: run the core runner first (docs/DEPLOYMENT.md).
--   1. ledger_app may read, write and remove only Ledger's rows of the active organization.
--   2. While the earlier release still runs, every row it writes to ledger.notifications is copied
--      forward, so nothing is lost between this migration and the deploy of the code that reads
--      the core table. The trigger goes with the table when a later release drops it.
--   3. The rows that exist are copied once, keeping their ids. Safe to run again.
-- ledger.notifications is left in place and is not written by the new code.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'ledger_app') THEN
    RAISE NOTICE 'ledger 0033: role ledger_app is missing, nothing to grant.';
    RETURN;
  END IF;
  GRANT SELECT, INSERT, UPDATE, DELETE ON core.notification_items TO ledger_app;
  DROP POLICY IF EXISTS ledger_notifications ON core.notification_items;
  CREATE POLICY ledger_notifications ON core.notification_items FOR ALL TO ledger_app
    USING (app = 'ledger' AND org_id = nullif(current_setting('ledger.org_id', true), '')::uuid)
    WITH CHECK (app = 'ledger' AND org_id = nullif(current_setting('ledger.org_id', true), '')::uuid);
END $$;
--> statement-breakpoint
-- Runs as the writer of ledger.notifications (no SECURITY DEFINER): ledger_app passes its own policy,
-- and nobody gains a way around it.
CREATE OR REPLACE FUNCTION ledger.notifications_copy_forward() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  INSERT INTO core.notification_items
    (id, org_id, user_id, app, kind, params, url, subject, read_at, archived_at, created_at, updated_at)
  VALUES (
    NEW.id, NEW.org_id, NEW.user_id, 'ledger',
    CASE WHEN NEW.kind = '' THEN 'unknown' ELSE left(NEW.kind, 120) END,
    CASE WHEN jsonb_typeof(NEW.params) = 'object' THEN NEW.params ELSE '{}'::jsonb END,
    CASE WHEN char_length(NEW.url) <= 2000 AND NEW.url ~ '^/([^/\\]|$)' AND NEW.url !~ '[[:cntrl:]]' THEN NEW.url END,
    NULL,
    NEW.read_at, NULL, NEW.created_at, NEW.updated_at
  )
  ON CONFLICT (id) DO UPDATE SET
    -- Read only ever goes on: the earlier release never undoes what the new code did.
    read_at = coalesce(core.notification_items.read_at, EXCLUDED.read_at),
    updated_at = greatest(core.notification_items.updated_at, EXCLUDED.updated_at)
  WHERE core.notification_items.app = 'ledger' AND core.notification_items.org_id = EXCLUDED.org_id;
  RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION ledger.notifications_copy_forward() FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'ledger_app') THEN
    GRANT EXECUTE ON FUNCTION ledger.notifications_copy_forward() TO ledger_app;
  END IF;
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS notifications_copy_forward ON ledger.notifications;
--> statement-breakpoint
CREATE TRIGGER notifications_copy_forward AFTER INSERT OR UPDATE ON ledger.notifications
  FOR EACH ROW EXECUTE FUNCTION ledger.notifications_copy_forward();
--> statement-breakpoint
DO $$
DECLARE
  found bigint;
  copied bigint;
BEGIN
  SELECT count(*) INTO found FROM ledger.notifications;
  INSERT INTO core.notification_items
    (id, org_id, user_id, app, kind, params, url, subject, read_at, archived_at, created_at, updated_at)
  SELECT
    n.id, n.org_id, n.user_id, 'ledger',
    CASE WHEN n.kind = '' THEN 'unknown' ELSE left(n.kind, 120) END,
    CASE WHEN jsonb_typeof(n.params) = 'object' THEN n.params ELSE '{}'::jsonb END,
    CASE WHEN char_length(n.url) <= 2000 AND n.url ~ '^/([^/\\]|$)' AND n.url !~ '[[:cntrl:]]' THEN n.url END,
    NULL,
    n.read_at, NULL, n.created_at, n.updated_at
  FROM ledger.notifications n
  ON CONFLICT (id) DO NOTHING;
  GET DIAGNOSTICS copied = ROW_COUNT;
  RAISE NOTICE 'ledger 0033: % notifications in ledger.notifications, % copied to core.notification_items, % already there.',
    found, copied, found - copied;
END $$;
