-- Keep the approval switch coupled to the bookkeeper role on demotion and promotion.
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'ledger_app') THEN
    ALTER POLICY ledger_template_add ON core.member_roles TO ledger_app
      WITH CHECK (app = 'ledger' AND org_id = nullif(current_setting('ledger.org_id', true), '')::uuid
             AND role_id IS NULL AND template IN ('ledger.owner', 'ledger.admin', 'ledger.bookkeeper', 'ledger.approver', 'ledger.viewer', 'ledger.submitter','ledger.approves_bills'));
    ALTER POLICY ledger_template_revoke ON core.member_roles TO ledger_app
      USING (app = 'ledger' AND org_id = nullif(current_setting('ledger.org_id', true), '')::uuid
             AND role_id IS NULL AND template IN ('ledger.owner', 'ledger.admin', 'ledger.bookkeeper', 'ledger.approver', 'ledger.viewer', 'ledger.submitter','ledger.approves_bills'));
  END IF;
END $$;
