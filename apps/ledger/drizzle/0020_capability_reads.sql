-- Requires Core 0023. No grants for application writes to configuration.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ledger_app') THEN
    RAISE NOTICE 'ledger_app unavailable, skipping Ledger policy grants';
    RETURN;
  END IF;
  GRANT SELECT ON core.capability_settings, core.organization_defaults, core.tax_thresholds TO ledger_app;
  CREATE POLICY ledger_settings_read ON core.capability_settings FOR SELECT TO ledger_app
    USING (org_id = (SELECT NULLIF(current_setting('ledger.org_id', true), '')::uuid)
           AND capability LIKE 'ledger.%');
  CREATE POLICY ledger_defaults_read ON core.organization_defaults FOR SELECT TO ledger_app
    USING (org_id = (SELECT NULLIF(current_setting('ledger.org_id', true), '')::uuid));
  CREATE POLICY ledger_thresholds_read ON core.tax_thresholds FOR SELECT TO ledger_app USING (true);
END $$;
