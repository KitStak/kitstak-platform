-- Pulse notifications move to the shared notification service (CORE-17, core 0066_notifications).
-- Needs core.notification_items: run the core runner first (docs/DEPLOYMENT.md).
--   1. pulse_app may read, write and remove only Pulse's rows of the active organization.
--   2. While the earlier release still runs, every row it writes to pulse.notifications is copied
--      forward, so nothing is lost between this migration and the deploy of the code that reads
--      the core table. The trigger goes with the table when a later release drops it.
--      A row it deletes (sample data cleared, "Delete all Pulse data", the alert or job removed)
--      is removed from the core table too, so it does not come back after the deploy.
--   3. The rows that exist are copied once, keeping their ids. Safe to run again.
--   4. The alert and the job a notification is about move into params as _alertId and _jobId.
-- pulse.notifications is left in place and is not written by the new code.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'pulse_app') THEN
    RAISE NOTICE 'pulse 0038: role pulse_app is missing, nothing to grant.';
    RETURN;
  END IF;
  GRANT SELECT, INSERT, UPDATE, DELETE ON core.notification_items TO pulse_app;
  DROP POLICY IF EXISTS pulse_notifications ON core.notification_items;
  CREATE POLICY pulse_notifications ON core.notification_items FOR ALL TO pulse_app
    USING (app = 'pulse' AND org_id = nullif(current_setting('pulse.org_id', true), '')::uuid)
    WITH CHECK (app = 'pulse' AND org_id = nullif(current_setting('pulse.org_id', true), '')::uuid);
END $$;
--> statement-breakpoint
-- Runs as the writer of pulse.notifications (no SECURITY DEFINER): pulse_app passes its own policy,
-- and nobody gains a way around it.
CREATE OR REPLACE FUNCTION pulse.notifications_copy_forward() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  INSERT INTO core.notification_items
    (id, org_id, user_id, app, kind, params, url, subject, read_at, archived_at, created_at, updated_at)
  VALUES (
    NEW.id, NEW.org_id, NEW.user_id, 'pulse',
    CASE WHEN NEW.kind = '' THEN 'unknown' ELSE left(NEW.kind, 120) END,
    CASE WHEN jsonb_typeof(NEW.params) = 'object' THEN NEW.params ELSE '{}'::jsonb END
      || jsonb_strip_nulls(jsonb_build_object('_alertId', NEW.alert_id, '_jobId', NEW.job_id)),
    CASE WHEN char_length(NEW.url) <= 2000 AND NEW.url ~ '^/([^/\\]|$)' AND NEW.url !~ '[[:cntrl:]]' THEN NEW.url END,
    NULL,
    NEW.read_at, NEW.archived_at, NEW.created_at, NEW.updated_at
  )
  ON CONFLICT (id) DO UPDATE SET
    -- Read and put away only ever go on: the earlier release never undoes what the new code did.
    read_at = coalesce(core.notification_items.read_at, EXCLUDED.read_at),
    archived_at = coalesce(core.notification_items.archived_at, EXCLUDED.archived_at),
    updated_at = greatest(core.notification_items.updated_at, EXCLUDED.updated_at)
  WHERE core.notification_items.app = 'pulse' AND core.notification_items.org_id = EXCLUDED.org_id;
  RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION pulse.notifications_copy_forward() FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'pulse_app') THEN
    GRANT EXECUTE ON FUNCTION pulse.notifications_copy_forward() TO pulse_app;
  END IF;
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS notifications_copy_forward ON pulse.notifications;
--> statement-breakpoint
CREATE TRIGGER notifications_copy_forward AFTER INSERT OR UPDATE ON pulse.notifications
  FOR EACH ROW EXECUTE FUNCTION pulse.notifications_copy_forward();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION pulse.notifications_delete_forward() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  DELETE FROM core.notification_items WHERE id = OLD.id AND app = 'pulse' AND org_id = OLD.org_id;
  RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION pulse.notifications_delete_forward() FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'pulse_app') THEN
    GRANT EXECUTE ON FUNCTION pulse.notifications_delete_forward() TO pulse_app;
  END IF;
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS notifications_delete_forward ON pulse.notifications;
--> statement-breakpoint
CREATE TRIGGER notifications_delete_forward AFTER DELETE ON pulse.notifications
  FOR EACH ROW EXECUTE FUNCTION pulse.notifications_delete_forward();
--> statement-breakpoint
DO $$
DECLARE
  found bigint;
  copied bigint;
BEGIN
  SELECT count(*) INTO found FROM pulse.notifications;
  INSERT INTO core.notification_items
    (id, org_id, user_id, app, kind, params, url, subject, read_at, archived_at, created_at, updated_at)
  SELECT
    n.id, n.org_id, n.user_id, 'pulse',
    CASE WHEN n.kind = '' THEN 'unknown' ELSE left(n.kind, 120) END,
    CASE WHEN jsonb_typeof(n.params) = 'object' THEN n.params ELSE '{}'::jsonb END
      || jsonb_strip_nulls(jsonb_build_object('_alertId', n.alert_id, '_jobId', n.job_id)),
    CASE WHEN char_length(n.url) <= 2000 AND n.url ~ '^/([^/\\]|$)' AND n.url !~ '[[:cntrl:]]' THEN n.url END,
    NULL,
    n.read_at, n.archived_at, n.created_at, n.updated_at
  FROM pulse.notifications n
  ON CONFLICT (id) DO NOTHING;
  GET DIAGNOSTICS copied = ROW_COUNT;
  RAISE NOTICE 'pulse 0038: % notifications in pulse.notifications, % copied to core.notification_items, % already there.',
    found, copied, found - copied;
END $$;
