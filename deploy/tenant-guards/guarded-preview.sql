-- Guarded Preview only. Provision credentials separately after the policies exist.
CREATE ROLE ks_pm_personal NOLOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS CONNECTION LIMIT 8;
CREATE ROLE ks_pm_directory NOLOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS CONNECTION LIMIT 8;
GRANT pm_app TO ks_pm_personal,ks_pm_directory WITH SET FALSE;
GRANT USAGE ON SCHEMA pm TO ks_pm_personal,ks_pm_directory;
GRANT SELECT ON pm.projects,pm.project_members,pm.tasks,pm.statuses,pm.favorites TO ks_pm_directory;
GRANT SELECT ON pm.projects,pm.project_members,pm.tasks,pm.spaces,pm.goals,pm.saved_views,pm.dashboards TO ks_pm_personal;
CREATE POLICY ks_personal_actor ON pm.favorites AS RESTRICTIVE FOR ALL TO ks_pm_personal
  USING (org_id=nullif(current_setting('pm.org_id',true),'')::uuid AND user_id=nullif(current_setting('pm.actor_id',true),'')::uuid)
  WITH CHECK (org_id=nullif(current_setting('pm.org_id',true),'')::uuid AND user_id=nullif(current_setting('pm.actor_id',true),'')::uuid);
GRANT SELECT, INSERT, DELETE ON pm.favorites TO ks_pm_personal;
CREATE POLICY ks_personal_actor ON pm.recents AS RESTRICTIVE FOR ALL TO ks_pm_personal
  USING (org_id=nullif(current_setting('pm.org_id',true),'')::uuid AND user_id=nullif(current_setting('pm.actor_id',true),'')::uuid)
  WITH CHECK (org_id=nullif(current_setting('pm.org_id',true),'')::uuid AND user_id=nullif(current_setting('pm.actor_id',true),'')::uuid);
GRANT SELECT, INSERT, UPDATE(visited_at) ON pm.recents TO ks_pm_personal;
CREATE POLICY ks_personal_actor ON pm.user_prefs AS RESTRICTIVE FOR ALL TO ks_pm_personal
  USING (org_id=nullif(current_setting('pm.org_id',true),'')::uuid AND user_id=nullif(current_setting('pm.actor_id',true),'')::uuid)
  WITH CHECK (org_id=nullif(current_setting('pm.org_id',true),'')::uuid AND user_id=nullif(current_setting('pm.actor_id',true),'')::uuid);
GRANT SELECT, INSERT, UPDATE(prefs,updated_at) ON pm.user_prefs TO ks_pm_personal;
CREATE ROLE ks_crm_personal NOLOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS CONNECTION LIMIT 8;
CREATE ROLE ks_crm_directory NOLOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS CONNECTION LIMIT 8;
GRANT crm_app TO ks_crm_personal,ks_crm_directory WITH SET FALSE;
GRANT USAGE ON SCHEMA crm TO ks_crm_personal,ks_crm_directory;
GRANT SELECT ON crm.boards,crm.board_members,crm.items,crm.workspaces,crm.workspace_members,crm.columns TO ks_crm_directory;
GRANT SELECT ON crm.boards,crm.board_members,crm.items,crm.workspaces,crm.workspace_members,crm.folders,crm.views,crm.dashboards TO ks_crm_personal;
CREATE POLICY ks_personal_actor ON crm.favorites AS RESTRICTIVE FOR ALL TO ks_crm_personal
  USING (org_id=nullif(current_setting('crm.org_id',true),'')::uuid AND user_id=nullif(current_setting('crm.actor_id',true),'')::uuid)
  WITH CHECK (org_id=nullif(current_setting('crm.org_id',true),'')::uuid AND user_id=nullif(current_setting('crm.actor_id',true),'')::uuid);
GRANT SELECT, INSERT, DELETE, UPDATE(position) ON crm.favorites TO ks_crm_personal;
CREATE POLICY ks_personal_actor ON crm.recent_visits AS RESTRICTIVE FOR ALL TO ks_crm_personal
  USING (org_id=nullif(current_setting('crm.org_id',true),'')::uuid AND user_id=nullif(current_setting('crm.actor_id',true),'')::uuid)
  WITH CHECK (org_id=nullif(current_setting('crm.org_id',true),'')::uuid AND user_id=nullif(current_setting('crm.actor_id',true),'')::uuid);
GRANT SELECT, INSERT, UPDATE(visited_at,visit_count) ON crm.recent_visits TO ks_crm_personal;
