-- Run warehouse-stop-intake.sql first. Drain or cancel pending jobs and stop workers.
BEGIN;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='3s';
LOCK TABLE wms_setup.jobs IN ACCESS EXCLUSIVE MODE;
DO $check$
BEGIN
 IF current_user<>session_user OR current_user IS DISTINCT FROM
 (SELECT pg_get_userbyid(nspowner) FROM pg_namespace WHERE nspname='wms_setup')
 OR has_schema_privilege('kitstak_auth','wms_setup','USAGE')
 OR has_any_column_privilege('kitstak_auth','wms_setup.jobs','INSERT')
 OR EXISTS(SELECT FROM wms_setup.jobs WHERE state IN ('queued','running'))
 THEN RAISE EXCEPTION 'Owner and drained warehouse queue required'; END IF;
END
$check$;
REVOKE INSERT(org_id,warehouse),SELECT(id,org_id,state,warehouse_code) ON wms_setup.jobs FROM kitstak_auth;
REVOKE USAGE ON SCHEMA wms_setup FROM kitstak_auth,warehouse_provisioner;
REVOKE EXECUTE ON FUNCTION wms_setup.provision(uuid,integer,text) FROM warehouse_provisioner;
COMMIT;
