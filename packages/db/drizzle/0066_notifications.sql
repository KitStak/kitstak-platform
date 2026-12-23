-- core.notification_items: the one in app notification list of the platform (CORE-17).
-- A row is `{ app, kind, params }` for one reader in one organization. Words are made at read
-- time by the app that owns the kind, so a reader who may not see money never receives it.
-- Read and written only through @kitstak/notifications (packages/platform/notifications).
-- No policies here: each guarded app grants its own role its own rows in its own runner.
CREATE TABLE core.notification_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES core.organization(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES core."user"(id) ON DELETE CASCADE,
  app text NOT NULL CHECK (app IN ('crm','wms','projects','pulse','crew','ledger')),
  kind text NOT NULL CHECK (char_length(kind) BETWEEN 1 AND 120),
  params jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(params) = 'object'),
  -- A path inside the app: one leading slash, never a host.
  url text CHECK (url IS NULL OR (char_length(url) <= 2000 AND url ~ '^/([^/\\]|$)' AND url !~ '[[:cntrl:]]')),
  -- What the notification is about. A newer one about the same thing replaces the older one.
  subject text CHECK (subject IS NULL OR char_length(subject) BETWEEN 1 AND 300),
  actor_id uuid REFERENCES core."user"(id) ON DELETE SET NULL,
  read_at timestamptz,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX notification_items_reader ON core.notification_items(org_id,user_id,app,created_at DESC,id DESC)
  WHERE archived_at IS NULL;
--> statement-breakpoint
CREATE INDEX notification_items_unread ON core.notification_items(org_id,user_id,app)
  WHERE read_at IS NULL AND archived_at IS NULL;
--> statement-breakpoint
CREATE INDEX notification_items_subject ON core.notification_items(org_id,user_id,app,subject)
  WHERE subject IS NOT NULL AND archived_at IS NULL;
--> statement-breakpoint
CREATE INDEX notification_items_age ON core.notification_items(app,created_at);
--> statement-breakpoint
ALTER TABLE core.notification_items ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON core.notification_items FROM PUBLIC;
--> statement-breakpoint
-- A second lock under every app's own policy: whatever a later policy allows, a role under row level
-- security reaches only rows of an organization its session is scoped to. Each app names its
-- organization in its own setting; an app's policy still has to name the app and that setting.
CREATE POLICY notification_items_org ON core.notification_items AS RESTRICTIVE FOR ALL TO PUBLIC
  USING (org_id = ANY (ARRAY[
    nullif(current_setting('core.org_id', true), ''), nullif(current_setting('crew.org_id', true), ''),
    nullif(current_setting('crm.org_id', true), ''), nullif(current_setting('ledger.org_id', true), ''),
    nullif(current_setting('pm.org_id', true), ''), nullif(current_setting('pulse.org_id', true), '')]::uuid[]))
  WITH CHECK (org_id = ANY (ARRAY[
    nullif(current_setting('core.org_id', true), ''), nullif(current_setting('crew.org_id', true), ''),
    nullif(current_setting('crm.org_id', true), ''), nullif(current_setting('ledger.org_id', true), ''),
    nullif(current_setting('pm.org_id', true), ''), nullif(current_setting('pulse.org_id', true), '')]::uuid[]));
