-- Only the guarded app's own role definitions and assignments, in the active organization.
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'crew_app') THEN
    GRANT SELECT ON core.roles, core.member_roles, core.role_permissions TO crew_app;
    CREATE POLICY crew_role_read ON core.roles FOR SELECT TO crew_app
      USING (app = 'crew' AND org_id = nullif(current_setting('crew.org_id', true), '')::uuid);
    CREATE POLICY crew_member_role_read ON core.member_roles FOR SELECT TO crew_app
      USING (app = 'crew' AND org_id = nullif(current_setting('crew.org_id', true), '')::uuid);
    CREATE POLICY crew_role_permission_read ON core.role_permissions FOR SELECT TO crew_app
      USING (EXISTS (SELECT FROM core.roles r WHERE r.id = role_id AND r.app = 'crew'
            AND r.org_id = nullif(current_setting('crew.org_id', true), '')::uuid));
  END IF;
END $$;
