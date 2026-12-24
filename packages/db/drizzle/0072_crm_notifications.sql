-- The CRM notifications that exist are copied to the shared notification service, keeping their ids
-- (CORE-17), where CRM 0014_core_notifications ran before core.notification_items (0066) was there and
-- could not do it. Without the triggers of CRM 0014 this copies nothing: 0014 then copies them itself,
-- with every row written until it runs. Nothing in crm.notifications changes. Safe to run again.
DO $$
DECLARE
  found bigint;
  copied bigint;
BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_trigger
     WHERE tgrelid = to_regclass('crm.notifications') AND tgname = 'notifications_copy_forward'
  ) THEN
    RAISE NOTICE 'core 0072: CRM 0014 has not run here, it copies the notifications itself.';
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
  RAISE NOTICE 'core 0072: % notifications in crm.notifications, % copied to core.notification_items. The rest were there already.',
    found, copied;
END $$;
