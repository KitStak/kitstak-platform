-- Only the guarded app's own role definitions and assignments, in the active organization.
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'pulse_app') THEN
    GRANT SELECT ON core.roles, core.member_roles, core.role_permissions TO pulse_app;
    CREATE POLICY pulse_role_read ON core.roles FOR SELECT TO pulse_app
      USING (app = 'pulse' AND org_id = nullif(current_setting('pulse.org_id', true), '')::uuid);
    CREATE POLICY pulse_member_role_read ON core.member_roles FOR SELECT TO pulse_app
      USING (app = 'pulse' AND org_id = nullif(current_setting('pulse.org_id', true), '')::uuid);
    CREATE POLICY pulse_role_permission_read ON core.role_permissions FOR SELECT TO pulse_app
      USING (EXISTS (SELECT FROM core.roles r WHERE r.id = role_id AND r.app = 'pulse'
            AND r.org_id = nullif(current_setting('pulse.org_id', true), '')::uuid));
  END IF;
END $$;
