-- App role editors can replace only the built-in templates shown in their own editor.
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'ledger_app') THEN
    GRANT INSERT, DELETE ON core.member_roles TO ledger_app;
    CREATE POLICY ledger_template_add ON core.member_roles FOR INSERT TO ledger_app
      WITH CHECK (app = 'ledger' AND org_id = nullif(current_setting('ledger.org_id', true), '')::uuid
             AND role_id IS NULL AND template IN ('ledger.owner', 'ledger.admin', 'ledger.bookkeeper', 'ledger.approver', 'ledger.viewer', 'ledger.submitter'));
    CREATE POLICY ledger_template_revoke ON core.member_roles FOR DELETE TO ledger_app
      USING (app = 'ledger' AND org_id = nullif(current_setting('ledger.org_id', true), '')::uuid
             AND role_id IS NULL AND template IN ('ledger.owner', 'ledger.admin', 'ledger.bookkeeper', 'ledger.approver', 'ledger.viewer', 'ledger.submitter'));
  END IF;
END $$;
