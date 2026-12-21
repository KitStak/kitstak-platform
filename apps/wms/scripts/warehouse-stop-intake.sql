-- Run independently as the queue owner. Commit the schema barrier even during active work.
BEGIN;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='3s';
DO $owner$
BEGIN
 IF current_user<>session_user OR current_user::regrole IS DISTINCT FROM
   (SELECT nspowner FROM pg_namespace WHERE nspname='wms_setup')
 THEN RAISE EXCEPTION 'Queue owner required'; END IF;
END
$owner$;
REVOKE USAGE ON SCHEMA wms_setup FROM kitstak_auth;
COMMIT;
-- Invalidate existing web statements as well. Leave worker execution available for drain.
BEGIN;
SET LOCAL lock_timeout='3s';
REVOKE INSERT(org_id,warehouse),SELECT(id,org_id,state,warehouse_code) ON wms_setup.jobs FROM kitstak_auth;
COMMIT;
