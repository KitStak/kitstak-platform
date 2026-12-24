-- The CRM inbox moves to the shared notification service (CORE-17, core 0066_notifications).
-- Uses core.notification_items. On a new database the CRM runner goes before the core runner, so that
-- table may not be there yet: nothing here needs it to exist. The grant is then made by the guard
-- runner, and the rows that exist are copied by core 0072_crm_notifications.
-- crm.notifications stays: it is the CRM record of what a notification is about (board, item, update),
-- which removes it with that record, and of how far its email got. The notification a person sees,
-- with its words and its read state, is the row with the same id in core.notification_items.
--   1. crm_app may read and write only CRM rows of the active organization. The role is made by
--      deploy/tenant-guards/stage.sql, so on a database where that runs later the guard runner
--      (deploy/tenant-guards/runtime.sql) makes the same grant.
--   2. A row written straight to crm.notifications, by the earlier release while it still runs or by
--      the seed, is copied to the service.
--   3. A row that is deleted, also with its board, item or update, takes its notification with it,
--      because a core table cannot cascade from an app's table.
--   4. The rows that exist are copied once, keeping their ids.
-- Safe to run again.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'crm_app')
    OR to_regclass('core.notification_items') IS NULL THEN
    RAISE NOTICE 'crm 0014: role crm_app or core.notification_items is missing, the guard runner makes the grant.';
    RETURN;
  END IF;
  GRANT SELECT, INSERT, UPDATE, DELETE ON core.notification_items TO crm_app;
  DROP POLICY IF EXISTS crm_notifications ON core.notification_items;
  CREATE POLICY crm_notifications ON core.notification_items FOR ALL TO crm_app
    USING (app = 'crm' AND org_id = nullif(current_setting('crm.org_id', true), '')::uuid)
    WITH CHECK (app = 'crm' AND org_id = nullif(current_setting('crm.org_id', true), '')::uuid);
END $$;
--> statement-breakpoint
-- SECURITY DEFINER, as in Projects 0021: it runs only as a trigger, after the row passed the policies
-- of crm.notifications, and writes one CRM row with the id, organization and reader of that row.
CREATE OR REPLACE FUNCTION crm.notifications_copy_forward() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  -- Before the core runner ran there is nothing to copy to. Core 0072 copies these rows.
  IF to_regclass('core.notification_items') IS NULL THEN RETURN NULL; END IF;
  IF TG_OP = 'UPDATE' THEN
    -- Only a change the earlier release makes is carried over, also back to unread.
    UPDATE core.notification_items i
       SET read_at = CASE WHEN NEW.read_at IS DISTINCT FROM OLD.read_at THEN NEW.read_at ELSE i.read_at END,
           created_at = NEW.created_at, updated_at = now()
     WHERE i.id = NEW.id AND i.app = 'crm' AND i.org_id = NEW.org_id AND i.user_id = NEW.user_id;
    RETURN NULL;
  END IF;
  INSERT INTO core.notification_items
    (id, org_id, user_id, app, kind, params, actor_id, read_at, created_at, updated_at)
  VALUES (
    NEW.id, NEW.org_id, NEW.user_id, 'crm', NEW.kind::text,
    CASE WHEN jsonb_typeof(NEW.payload) = 'object' THEN NEW.payload ELSE '{}'::jsonb END,
    NEW.actor_id, NEW.read_at, NEW.created_at, NEW.created_at)
  ON CONFLICT (id) DO NOTHING;
  RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION crm.notifications_copy_forward() FROM PUBLIC;
--> statement-breakpoint
-- SECURITY DEFINER too: a person is also deleted by logins with no right to core.notification_items,
-- and the rows of crm.notifications go with them. It removes only the row with the same id.
CREATE OR REPLACE FUNCTION crm.notifications_delete_item() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF to_regclass('core.notification_items') IS NULL THEN RETURN NULL; END IF;
  DELETE FROM core.notification_items i
   WHERE i.id = OLD.id AND i.app = 'crm' AND i.org_id = OLD.org_id;
  RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION crm.notifications_delete_item() FROM PUBLIC;
--> statement-breakpoint
DROP TRIGGER IF EXISTS notifications_copy_forward ON crm.notifications;
--> statement-breakpoint
CREATE TRIGGER notifications_copy_forward
  AFTER INSERT OR UPDATE OF read_at, created_at ON crm.notifications
  FOR EACH ROW EXECUTE FUNCTION crm.notifications_copy_forward();
--> statement-breakpoint
DROP TRIGGER IF EXISTS notifications_delete_item ON crm.notifications;
--> statement-breakpoint
CREATE TRIGGER notifications_delete_item AFTER DELETE ON crm.notifications
  FOR EACH ROW EXECUTE FUNCTION crm.notifications_delete_item();
--> statement-breakpoint
-- The triggers above hold off writers until this commits, so no row falls between them and the copy.
DO $$
DECLARE
  found bigint;
  copied bigint;
BEGIN
  IF to_regclass('core.notification_items') IS NULL THEN
    RAISE NOTICE 'crm 0014: core.notification_items is missing, core 0072 copies the notifications.';
    RETURN;
  END IF;
  SELECT count(*) INTO found FROM crm.notifications;
  INSERT INTO core.notification_items
    (id, org_id, user_id, app, kind, params, actor_id, read_at, created_at, updated_at)
  SELECT
    n.id, n.org_id, n.user_id, 'crm', n.kind::text,
    CASE WHEN jsonb_typeof(n.payload) = 'object' THEN n.payload ELSE '{}'::jsonb END,
    n.actor_id, n.read_at, n.created_at, n.created_at
  FROM crm.notifications n
  ON CONFLICT (id) DO NOTHING;
  GET DIAGNOSTICS copied = ROW_COUNT;
  RAISE NOTICE 'crm 0014: % notifications in crm.notifications, % copied to core.notification_items. The rest were there already.',
    found, copied;
END $$;
