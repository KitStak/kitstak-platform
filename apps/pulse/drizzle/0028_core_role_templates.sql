-- App role editors can replace only the built-in templates shown in their own editor.
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'pulse_app') THEN
    GRANT INSERT, DELETE ON core.member_roles TO pulse_app;
    CREATE POLICY pulse_template_add ON core.member_roles FOR INSERT TO pulse_app
      WITH CHECK (app = 'pulse' AND org_id = nullif(current_setting('pulse.org_id', true), '')::uuid
             AND role_id IS NULL AND template IN ('pulse.owner', 'pulse.admin', 'pulse.manager', 'pulse.supervisor', 'pulse.viewer', 'pulse.sees_money'));
    CREATE POLICY pulse_template_revoke ON core.member_roles FOR DELETE TO pulse_app
      USING (app = 'pulse' AND org_id = nullif(current_setting('pulse.org_id', true), '')::uuid
             AND role_id IS NULL AND template IN ('pulse.owner', 'pulse.admin', 'pulse.manager', 'pulse.supervisor', 'pulse.viewer', 'pulse.sees_money'));
  END IF;
END $$;
