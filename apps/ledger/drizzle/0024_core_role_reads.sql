-- Only the guarded app's own role definitions and assignments, in the active organization.
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'ledger_app') THEN
    GRANT SELECT ON core.roles, core.member_roles, core.role_permissions TO ledger_app;
    CREATE POLICY ledger_role_read ON core.roles FOR SELECT TO ledger_app
      USING (app = 'ledger' AND org_id = nullif(current_setting('ledger.org_id', true), '')::uuid);
    CREATE POLICY ledger_member_role_read ON core.member_roles FOR SELECT TO ledger_app
      USING (app = 'ledger' AND org_id = nullif(current_setting('ledger.org_id', true), '')::uuid);
    CREATE POLICY ledger_role_permission_read ON core.role_permissions FOR SELECT TO ledger_app
      USING (EXISTS (SELECT FROM core.roles r WHERE r.id = role_id AND r.app = 'ledger'
            AND r.org_id = nullif(current_setting('ledger.org_id', true), '')::uuid));
  END IF;
END $$;
