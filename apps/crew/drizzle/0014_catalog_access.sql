DO $$
BEGIN
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='crew_app') THEN
  GRANT SELECT,INSERT,DELETE ON core.catalog_bindings TO crew_app;
  CREATE POLICY crew_department_links ON core.catalog_bindings TO crew_app
    USING(kind='department' AND org_id=nullif(current_setting('crew.org_id',true),'')::uuid)
    WITH CHECK(kind='department' AND org_id=nullif(current_setting('crew.org_id',true),'')::uuid);
 END IF;
END $$;
