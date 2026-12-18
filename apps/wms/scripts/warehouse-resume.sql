-- Run as the original Core owner after suspension with the worker and dispatch stopped.
BEGIN;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='3s';
LOCK TABLE wms_setup.jobs IN ACCESS EXCLUSIVE MODE;
DO $resume$
DECLARE stamp text;
BEGIN
 IF current_user<>session_user OR current_user::regrole IS DISTINCT FROM
   (SELECT nspowner FROM pg_namespace WHERE nspname='wms_setup')
   OR EXISTS(SELECT FROM wms_setup.jobs WHERE state IN ('queued','running'))
   OR EXISTS(SELECT FROM wms_setup.inflight)
   OR EXISTS(SELECT FROM pg_namespace n CROSS JOIN LATERAL aclexplode(n.nspacl) a WHERE n.nspname='wms_setup' AND a.grantee<>n.nspowner)
   OR EXISTS(SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE p.pronamespace='wms_setup'::regnamespace AND a.grantee<>p.proowner)
   OR EXISTS(SELECT FROM pg_attribute a CROSS JOIN LATERAL aclexplode(a.attacl) x
      WHERE a.attrelid IN (SELECT oid FROM pg_class WHERE relnamespace='wms_setup'::regnamespace)
      AND x.grantee<>'warehouse_provisioner'::regrole)
   OR EXISTS(SELECT FROM pg_auth_members WHERE member='warehouse_provisioner'::regrole
       OR roleid='warehouse_provisioner'::regrole AND (inherit_option OR set_option))
   OR NOT EXISTS(SELECT FROM pg_roles WHERE rolname='warehouse_provisioner' AND rolcanlogin
       AND NOT (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication))
   OR has_function_privilege('public','core.role_enabled(uuid,text)','EXECUTE')
   OR has_function_privilege('warehouse_provisioner','core.role_enabled(uuid,text)','EXECUTE')
 THEN RAISE EXCEPTION 'Expected original suspended and drained queue'; END IF;
 SELECT encode(sha256(convert_to(string_agg(item,E'\n' ORDER BY item COLLATE "C"),'UTF8')),'hex') INTO stamp
 FROM (
  SELECT concat_ws('|','policy',polrelid::regclass,polname,polcmd,polpermissive,polroles,
       pg_get_expr(polqual,polrelid),pg_get_expr(polwithcheck,polrelid)) item
    FROM pg_policy WHERE polrelid IN (SELECT oid FROM pg_class WHERE relnamespace='wms_setup'::regnamespace)
  UNION ALL
  SELECT concat_ws('|','procedure',pg_get_functiondef(oid),proowner)
    FROM pg_proc WHERE pronamespace='wms_setup'::regnamespace OR oid='core.role_enabled(uuid,text)'::regprocedure
  UNION ALL
  SELECT concat_ws('|','table',oid::regclass,relowner,relrowsecurity,relforcerowsecurity,relacl)
    FROM pg_class WHERE relnamespace='wms_setup'::regnamespace AND relkind='r'
  UNION ALL
  SELECT concat_ws('|','trigger',pg_get_triggerdef(oid),tgenabled)
    FROM pg_trigger WHERE tgrelid IN (SELECT oid FROM pg_class WHERE relnamespace='wms_setup'::regnamespace)
    AND NOT tgisinternal
  UNION ALL
  SELECT concat_ws('|','column',attrelid::regclass,attname,atttypid,attnotnull,pg_get_expr(adbin,adrelid))
    FROM pg_attribute LEFT JOIN pg_attrdef ON attrelid=adrelid AND attnum=adnum
    WHERE attrelid IN (SELECT oid FROM pg_class WHERE relnamespace='wms_setup'::regnamespace AND relkind='r')
     AND attnum>0 AND NOT attisdropped
 ) definitions;
 IF obj_description('wms_setup'::regnamespace,'pg_namespace') IS DISTINCT FROM 'warehouse queue v1 '||stamp
 THEN RAISE EXCEPTION 'Queue definition changed'; END IF;
END
$resume$;
GRANT EXECUTE ON FUNCTION wms_setup.provision(uuid,integer,text) TO warehouse_provisioner;
GRANT USAGE ON SCHEMA wms_setup TO kitstak_auth,warehouse_provisioner;
GRANT INSERT(org_id,warehouse), SELECT(id,org_id,state,warehouse_code) ON wms_setup.jobs TO kitstak_auth;
COMMIT;
