DO $$
BEGIN
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='pulse_app') THEN
  GRANT SELECT,INSERT,DELETE ON core.catalog_bindings TO pulse_app;
  CREATE POLICY pulse_service_links ON core.catalog_bindings TO pulse_app
    USING(kind='service' AND org_id=nullif(current_setting('pulse.org_id',true),'')::uuid)
    WITH CHECK(kind='service' AND org_id=nullif(current_setting('pulse.org_id',true),'')::uuid);
 END IF;
END $$;
