-- Apply after guarded-preview.sql in the synthetic Preview database only.
-- Older Preview readers without an actor must see no favorites.
GRANT SELECT ON pm.spaces TO ks_pm_directory;
CREATE POLICY ks_directory_actor ON pm.favorites AS RESTRICTIVE FOR SELECT TO ks_pm_directory
  USING (org_id=nullif(current_setting('pm.org_id',true),'')::uuid
    AND user_id=nullif(current_setting('pm.actor_id',true),'')::uuid);
