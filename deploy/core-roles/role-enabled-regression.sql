-- Read-only regression on a migrated seven-app fixture. Run as the test administrator:
-- psql -X -v ON_ERROR_STOP=1 -f deploy/core-roles/role-enabled-regression.sql
BEGIN READ ONLY;
SET LOCAL search_path=pg_catalog;
SET LOCAL statement_timeout='15s';
DO $test$
DECLARE
  fn constant oid := 'core.role_enabled(uuid,text)'::regprocedure;
  scope constant uuid := gen_random_uuid();
  app text;
  actor text;
BEGIN
  IF has_function_privilege('public',fn,'EXECUTE')
    OR NOT has_function_privilege((SELECT proowner FROM pg_proc WHERE oid=fn),fn,'EXECUTE')
    OR EXISTS (SELECT FROM pg_roles WHERE rolname IN ('anon','authenticated','kitstak_auth','kitstak_release_ro')
               AND has_function_privilege(oid,fn,'EXECUTE')) THEN
    RAISE EXCEPTION 'Unexpected owner or public execution rights';
  END IF;
  IF to_regrole('kitstak_scoped') IS NOT NULL THEN
    FOREACH app IN ARRAY ARRAY['portal','wms','crm','projects','crew','ledger','pulse'] LOOP
      IF NOT has_function_privilege('kitstak_'||app,fn,'EXECUTE') THEN
        RAISE EXCEPTION 'Required service execution unavailable';
      END IF;
    END LOOP;
  END IF;
  FOREACH app IN ARRAY ARRAY['crew','ledger','pulse'] LOOP
    actor := app||'_app';
    EXECUTE format('SET LOCAL ROLE %I',actor);
    PERFORM set_config(app||'.org_id',scope::text,true);
    IF current_user<>actor OR core.role_enabled(scope,app) IS DISTINCT FROM false
       OR core.role_enabled(scope,'core') IS DISTINCT FROM false THEN
      RAISE EXCEPTION 'Unexpected activation for absent organization';
    END IF;
    RESET ROLE;
  END LOOP;
END
$test$;
ROLLBACK;
