-- Only department identifiers and retirement state, scoped to the active Crew organization.
DO $$
BEGIN
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='crew_app') THEN
  GRANT SELECT(org_id,kind,code,archived) ON core.catalog_entries TO crew_app;
  CREATE POLICY crew_department_review ON core.catalog_entries FOR SELECT TO crew_app
    USING(kind='department' AND org_id=nullif(current_setting('crew.org_id',true),'')::uuid);
 END IF;
END $$;
