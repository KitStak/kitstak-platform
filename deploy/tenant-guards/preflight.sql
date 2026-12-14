-- Read-only catalog inventory. Does not grant privileges or change runtime roles.
-- A nonzero gap requires a table-level review. A zero count alone cannot prove isolation.
WITH apps AS (
  SELECT app, app || '_app' AS guard
  FROM unnest(ARRAY['crm','pm','crew','ledger','pulse']) AS names(app)
), scoped AS (
  SELECT n.nspname AS app, c.oid, c.relrowsecurity, c.relowner, c.relnamespace
  FROM pg_class c
  JOIN pg_namespace n ON c.relnamespace=n.oid
  WHERE c.relkind IN ('r','p')
    AND EXISTS (SELECT FROM pg_attribute a WHERE a.attrelid=c.oid
      AND a.attnum>0 AND NOT a.attisdropped AND a.attname='org_id' AND a.atttypid='uuid'::regtype)
)
SELECT a.app, r.oid IS NOT NULL AS role_exists,
  NOT (r.rolreplication OR r.rolcanlogin OR r.rolsuper OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole) AS restricted_role,
  (SELECT count(*) FROM pg_class t JOIN pg_namespace ns ON ns.oid=t.relnamespace
   WHERE ns.nspname=a.app AND t.relkind IN ('r','p')
   AND NOT EXISTS (SELECT FROM scoped other WHERE other.oid=t.oid)) AS outside_uuid_scope,
  (SELECT count(*) FROM pg_auth_members m WHERE m.member=r.oid) AS parent_roles,
  count(s.oid) FILTER (WHERE r.oid IS NOT NULL AND has_schema_privilege(r.oid,s.relnamespace,'USAGE')
    AND has_any_column_privilege(r.oid,s.oid,'INSERT, UPDATE')
    AND NOT has_table_privilege(r.oid,s.oid,'INSERT, UPDATE')) AS column_only_writes,
  count(s.oid) AS scoped_tables,
  count(s.oid) FILTER (WHERE NOT s.relrowsecurity) AS missing_rls,
  count(s.oid) FILTER (WHERE s.relowner=r.oid) AS role_owned,
  count(s.oid) FILTER (WHERE NOT EXISTS (
    SELECT FROM pg_policy p WHERE p.polrelid=s.oid AND p.polpermissive AND p.polcmd='*'
      AND p.polqual IS NOT NULL AND p.polwithcheck IS NOT NULL AND (0=ANY(p.polroles) OR r.oid=ANY(p.polroles))
  )) AS no_app_policy,
  count(s.oid) FILTER (WHERE a.app IN ('crm','pm') AND NOT EXISTS (
    SELECT FROM pg_policy p WHERE p.polrelid=s.oid AND NOT p.polpermissive AND p.polcmd='*'
      AND p.polqual IS NOT NULL AND p.polwithcheck IS NOT NULL AND r.oid=ANY(p.polroles)
  )) AS missing_staged_limit,
  count(s.oid) FILTER (WHERE r.oid IS NOT NULL AND has_schema_privilege(r.oid,s.relnamespace,'USAGE')
    AND has_table_privilege(r.oid,s.oid,'INSERT, UPDATE, DELETE')) AS writable,
  count(s.oid) FILTER (WHERE r.oid IS NOT NULL AND has_table_privilege(r.oid,s.oid,'SELECT')) AS selectable
FROM apps a LEFT JOIN pg_roles r ON r.rolname=a.guard LEFT JOIN scoped s ON a.app=s.app
GROUP BY r.rolreplication,a.app,r.oid,r.rolcanlogin,r.rolsuper,r.rolbypassrls,r.rolcreatedb,r.rolcreaterole
ORDER BY a.app;
