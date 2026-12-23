-- The Projects inbox moves to the shared notification service (CORE-17, core 0066_notifications).
-- Needs core.notification_items: run the core runner first (docs/DEPLOYMENT.md).
-- pm.notifications stays: it is the Projects record of what a notification is about (project, task,
-- comment), which decides who may still see it, and of how far its email got. The notification a
-- person sees, with its words and its read and put away state, is the row with the same id in
-- core.notification_items.
--   1. pm_app may read and write only Projects rows of the active organization. The role is made by
--      deploy/tenant-guards/stage.sql, so on a database where that runs later the guard runner
--      (deploy/tenant-guards/runtime.sql) makes the same grant.
--   2. A row written straight to pm.notifications is copied to the service: by the earlier release
--      while it still runs, and by @kitstak/pm-bridge when the CRM or the WMS makes a task.
--   3. A row that is deleted, also with its project, task or comment, takes its notification with it,
--      because a core table cannot cascade from an app's table.
--   4. The rows that exist are copied once, keeping their ids. Safe to run again.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'pm_app') THEN
    RAISE NOTICE 'projects 0021: role pm_app is missing, the guard runner makes the grant.';
    RETURN;
  END IF;
  GRANT SELECT, INSERT, UPDATE, DELETE ON core.notification_items TO pm_app;
  DROP POLICY IF EXISTS projects_notifications ON core.notification_items;
  CREATE POLICY projects_notifications ON core.notification_items FOR ALL TO pm_app
    USING (app = 'projects' AND org_id = nullif(current_setting('pm.org_id', true), '')::uuid)
    WITH CHECK (app = 'projects' AND org_id = nullif(current_setting('pm.org_id', true), '')::uuid);
END $$;
--> statement-breakpoint
-- SECURITY DEFINER, unlike the copy triggers of the other apps: the CRM and WMS logins may add a row
-- to pm.notifications for their organization and have no right to core.notification_items, and this
-- keeps it so. It runs only as a trigger, after the row passed the policies of pm.notifications, and
-- writes one Projects row with the id, organization and reader of that row.
CREATE OR REPLACE FUNCTION pm.notifications_copy_forward() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    -- Read and put away only ever go on: the earlier release never undoes what the new code did.
    UPDATE core.notification_items i
       SET read_at = coalesce(i.read_at, NEW.read_at), archived_at = coalesce(i.archived_at, NEW.archived_at),
           created_at = NEW.created_at, updated_at = now()
     WHERE i.id = NEW.id AND i.app = 'projects' AND i.org_id = NEW.org_id AND i.user_id = NEW.user_id;
    RETURN NULL;
  END IF;
  INSERT INTO core.notification_items
    (id, org_id, user_id, app, kind, params, url, actor_id, read_at, archived_at, created_at, updated_at)
  SELECT
    NEW.id, NEW.org_id, NEW.user_id, 'projects', NEW.kind,
    jsonb_build_object('title', NEW.title, 'body', NEW.body, 'projectId', NEW.project_id,
                       'taskId', NEW.task_id, 'commentId', NEW.comment_id),
    CASE WHEN char_length(NEW.url) <= 2000 AND NEW.url ~ '^/([^/\\]|$)' AND NEW.url !~ '[[:cntrl:]]' THEN NEW.url END,
    (SELECT a.id FROM core."user" a WHERE a.id = NEW.actor_id),
    NEW.read_at, NEW.archived_at, NEW.created_at, NEW.created_at
  WHERE EXISTS (SELECT FROM core."user" u WHERE u.id = NEW.user_id)
    AND EXISTS (SELECT FROM core.organization o WHERE o.id = NEW.org_id)
  ON CONFLICT (id) DO NOTHING;
  RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION pm.notifications_copy_forward() FROM PUBLIC;
--> statement-breakpoint
-- Runs as whoever deletes the row (no SECURITY DEFINER).
CREATE OR REPLACE FUNCTION pm.notifications_delete_item() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  DELETE FROM core.notification_items i
   WHERE i.id = OLD.id AND i.app = 'projects' AND i.org_id = OLD.org_id;
  RETURN NULL;
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS notifications_copy_forward ON pm.notifications;
--> statement-breakpoint
CREATE TRIGGER notifications_copy_forward
  AFTER INSERT OR UPDATE OF read_at, archived_at, created_at ON pm.notifications
  FOR EACH ROW EXECUTE FUNCTION pm.notifications_copy_forward();
--> statement-breakpoint
DROP TRIGGER IF EXISTS notifications_delete_item ON pm.notifications;
--> statement-breakpoint
CREATE TRIGGER notifications_delete_item AFTER DELETE ON pm.notifications
  FOR EACH ROW EXECUTE FUNCTION pm.notifications_delete_item();
--> statement-breakpoint
DO $$
DECLARE
  found bigint;
  copied bigint;
BEGIN
  SELECT count(*) INTO found FROM pm.notifications;
  INSERT INTO core.notification_items
    (id, org_id, user_id, app, kind, params, url, actor_id, read_at, archived_at, created_at, updated_at)
  SELECT
    n.id, n.org_id, n.user_id, 'projects', n.kind,
    jsonb_build_object('title', n.title, 'body', n.body, 'projectId', n.project_id,
                       'taskId', n.task_id, 'commentId', n.comment_id),
    CASE WHEN char_length(n.url) <= 2000 AND n.url ~ '^/([^/\\]|$)' AND n.url !~ '[[:cntrl:]]' THEN n.url END,
    a.id, n.read_at, n.archived_at, n.created_at, n.created_at
  FROM pm.notifications n
  JOIN core."user" u ON u.id = n.user_id
  JOIN core.organization o ON o.id = n.org_id
  LEFT JOIN core."user" a ON a.id = n.actor_id
  ON CONFLICT (id) DO NOTHING;
  GET DIAGNOSTICS copied = ROW_COUNT;
  RAISE NOTICE 'projects 0021: % notifications in pm.notifications, % copied to core.notification_items. The rest were there already or belong to a person or organization that is gone.',
    found, copied;
END $$;
