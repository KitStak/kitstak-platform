-- Read-only regression on a migrated seven-app fixture with at least one
-- organization with both Core and the guard product enabled per guard. Run as the test administrator:
-- psql -X -v ON_ERROR_STOP=1 -f deploy/core-roles/role-enabled-regression.sql
BEGIN READ ONLY;
SET LOCAL search_path=pg_catalog;
SET LOCAL statement_timeout='15s';
DO $test$
<<guard_test>>
DECLARE
  enabled_org uuid;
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
    SELECT c.org_id INTO enabled_org FROM core.role_cutover c
      WHERE c.app=guard_test.app AND EXISTS (
        SELECT FROM core.role_cutover other WHERE other.org_id=c.org_id AND other.app='core'
      ) ORDER BY c.org_id LIMIT 1;
    IF enabled_org IS NULL THEN
      RAISE EXCEPTION 'Missing activated guard fixture for %',app;
    END IF;
    EXECUTE format('SET LOCAL ROLE %I',actor);
    PERFORM set_config(app||'.org_id',scope::text,true);
    IF current_user<>actor OR core.role_enabled(scope,app) IS DISTINCT FROM false
       OR core.role_enabled(scope,'core') IS DISTINCT FROM false THEN
      RAISE EXCEPTION 'Unexpected activation for absent organization';
    END IF;
    IF core.role_enabled(enabled_org,app) IS DISTINCT FROM false THEN
      RAISE EXCEPTION 'Foreign organization activation visible';
    END IF;
    PERFORM set_config(app||'.org_id','',true);
    IF core.role_enabled(enabled_org,app) IS DISTINCT FROM false THEN
      RAISE EXCEPTION 'Missing scope allowed activation lookup';
    END IF;
    PERFORM set_config(app||'.org_id',enabled_org::text,true);
    IF core.role_enabled(enabled_org,app) IS DISTINCT FROM true
       OR core.role_enabled(enabled_org,'core') IS DISTINCT FROM false THEN
      RAISE EXCEPTION 'Expected own product activation only';
    END IF;
    RESET ROLE;
  END LOOP;
END
$test$;
ROLLBACK;
