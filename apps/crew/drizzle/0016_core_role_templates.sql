-- App role editors can replace only the built-in templates shown in their own editor.
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'crew_app') THEN
    GRANT INSERT, DELETE ON core.member_roles TO crew_app;
    CREATE POLICY crew_template_add ON core.member_roles FOR INSERT TO crew_app
      WITH CHECK (app = 'crew' AND org_id = nullif(current_setting('crew.org_id', true), '')::uuid
             AND role_id IS NULL AND template IN ('crew.owner', 'crew.admin', 'crew.payroll', 'crew.supervisor', 'crew.lead', 'crew.viewer'));
    CREATE POLICY crew_template_revoke ON core.member_roles FOR DELETE TO crew_app
      USING (app = 'crew' AND org_id = nullif(current_setting('crew.org_id', true), '')::uuid
             AND role_id IS NULL AND template IN ('crew.owner', 'crew.admin', 'crew.payroll', 'crew.supervisor', 'crew.lead', 'crew.viewer'));
  END IF;
END $$;
