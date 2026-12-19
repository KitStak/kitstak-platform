-- Run as the original Core owner after suspension with the worker and dispatch stopped.
BEGIN;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='3s';
LOCK TABLE wms_setup.jobs,wms_setup.events,wms_setup.inflight IN ACCESS EXCLUSIVE MODE;
DO $resume$
DECLARE stamp text;
BEGIN
 IF current_user<>session_user OR current_user::regrole IS DISTINCT FROM
   (SELECT nspowner FROM pg_namespace WHERE nspname='wms_setup')
   OR EXISTS(SELECT FROM wms_setup.jobs WHERE state IN ('queued','running'))
   OR EXISTS(SELECT FROM wms_setup.inflight)
   OR EXISTS(SELECT FROM pg_namespace n CROSS JOIN LATERAL aclexplode(n.nspacl) a WHERE n.nspname='wms_setup' AND a.grantee<>n.nspowner)
   OR EXISTS(SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE p.pronamespace='wms_setup'::regnamespace AND a.grantee<>p.proowner)
   OR EXISTS(
     WITH expected(rel,col,priv) AS (VALUES
       ('jobs','state','UPDATE'),('jobs','touched_at','UPDATE'),('jobs','generation','UPDATE'),
       ('jobs','warehouse','UPDATE'),('jobs','warehouse_code','UPDATE')
     ), actual AS (
       SELECT c.relname::text rel,a.attname::text col,x.privilege_type priv,x.grantor,x.grantee,x.is_grantable
       FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid
       CROSS JOIN LATERAL aclexplode(a.attacl) x WHERE c.relnamespace='wms_setup'::regnamespace
     )
     SELECT FROM expected e FULL JOIN actual a USING(rel,col,priv)
     WHERE e.rel IS NULL OR a.rel IS NULL OR a.grantee<>'warehouse_provisioner'::regrole
       OR a.grantor<>current_user::regrole OR a.is_grantable
   )
   OR NOT EXISTS(SELECT FROM pg_roles WHERE rolname='warehouse_custodian'
      AND NOT (rolcanlogin OR rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication))
   OR NOT has_database_privilege('warehouse_custodian',current_database(),'CREATE')
   OR NOT pg_has_role((SELECT proowner FROM pg_proc WHERE oid='core.role_enabled(uuid,text)'::regprocedure),'warehouse_provisioner','USAGE')
   OR NOT pg_has_role((SELECT proowner FROM pg_proc WHERE oid='core.role_enabled(uuid,text)'::regprocedure),'warehouse_custodian','SET')
   OR NOT pg_has_role((SELECT proowner FROM pg_proc WHERE oid='core.role_enabled(uuid,text)'::regprocedure),'warehouse_custodian','USAGE')
   OR EXISTS(SELECT FROM pg_auth_members WHERE member IN ('warehouse_provisioner'::regrole,'warehouse_custodian'::regrole)
      OR roleid IN ('warehouse_provisioner'::regrole,'warehouse_custodian'::regrole)
         AND member<>(SELECT proowner FROM pg_proc WHERE oid='core.role_enabled(uuid,text)'::regprocedure))
   OR has_schema_privilege('warehouse_provisioner','wms','CREATE')
   OR NOT EXISTS(SELECT FROM pg_policy WHERE polrelid='wms.__tenant_migrations'::regclass
      AND polname='worker_ledger' AND polpermissive AND polcmd='r'
      AND polroles=ARRAY['warehouse_provisioner'::regrole::oid] AND pg_get_expr(polqual,polrelid)='true')
   OR EXISTS(SELECT FROM pg_class t WHERE t.relnamespace='wms'::regnamespace AND t.relkind IN ('r','p')
     AND (NOT t.relrowsecurity OR t.relowner='warehouse_provisioner'::regrole
      OR NOT has_table_privilege('warehouse_provisioner',t.oid,'SELECT')
      OR has_any_column_privilege('warehouse_provisioner',t.oid,'INSERT,UPDATE')
      OR has_table_privilege('warehouse_provisioner',t.oid,'DELETE,TRUNCATE,TRIGGER')
      OR EXISTS(SELECT FROM pg_policy p WHERE p.polrelid=t.oid
         AND p.polroles && ARRAY[0::oid,'warehouse_provisioner'::regrole::oid]
         AND NOT (p.polname='worker_ledger' AND p.polrelid='wms.__tenant_migrations'::regclass))))
   OR EXISTS(SELECT FROM pg_class t WHERE t.relnamespace='wms'::regnamespace AND t.relkind IN ('v','m','f')
     AND has_any_column_privilege('warehouse_provisioner',t.oid,'SELECT'))
   OR NOT EXISTS(SELECT FROM pg_roles WHERE rolname='warehouse_provisioner' AND rolcanlogin
       AND NOT (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication))
   OR has_function_privilege('public','core.role_enabled(uuid,text)','EXECUTE')
   OR has_function_privilege('warehouse_provisioner','core.role_enabled(uuid,text)','EXECUTE')
 THEN RAISE EXCEPTION 'Expected original suspended and drained queue'; END IF;
 SELECT encode(sha256(convert_to(string_agg(item,E'\n' ORDER BY item COLLATE "C"),'UTF8')),'hex') INTO stamp
 FROM (
  SELECT concat_ws('|','policy',polrelid::regclass,polname,polcmd,polpermissive,
       ARRAY(SELECT CASE WHEN r=0 THEN 'PUBLIC' ELSE pg_get_userbyid(r)::text END AS role_name
             FROM unnest(polroles) r ORDER BY 1),
       pg_get_expr(polqual,polrelid),pg_get_expr(polwithcheck,polrelid)) item
    FROM pg_policy WHERE polrelid IN (SELECT oid FROM pg_class WHERE relnamespace='wms_setup'::regnamespace)
  UNION ALL
  SELECT concat_ws('|','procedure',pg_get_functiondef(oid),pg_get_userbyid(proowner))
    FROM pg_proc WHERE pronamespace='wms_setup'::regnamespace OR oid='core.role_enabled(uuid,text)'::regprocedure
  UNION ALL
  SELECT concat_ws('|','table',oid::regclass,pg_get_userbyid(relowner),relrowsecurity,relforcerowsecurity)
    FROM pg_class WHERE relnamespace='wms_setup'::regnamespace AND relkind='r'
  UNION ALL
  SELECT concat_ws('|','table_acl',c.oid::regclass,pg_get_userbyid(x.grantor),
       CASE WHEN x.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(x.grantee)::text END,
       x.privilege_type,x.is_grantable)
    FROM pg_class c CROSS JOIN LATERAL aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) x
    WHERE c.relnamespace='wms_setup'::regnamespace AND c.relkind='r'
  UNION ALL
  -- Suspension removes all web grants. Resume separately requires the exact worker column set.
  SELECT concat_ws('|','column_acl',a.attrelid::regclass,a.attname,pg_get_userbyid(x.grantor),
       CASE WHEN x.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(x.grantee)::text END,
       x.privilege_type,x.is_grantable)
    FROM pg_attribute a CROSS JOIN LATERAL aclexplode(a.attacl) x
    WHERE a.attrelid IN (SELECT oid FROM pg_class WHERE relnamespace='wms_setup'::regnamespace)
      AND x.grantee<>'kitstak_auth'::regrole
  UNION ALL
  SELECT concat_ws('|','trigger',pg_get_triggerdef(oid),tgenabled)
    FROM pg_trigger WHERE tgrelid IN (SELECT oid FROM pg_class WHERE relnamespace='wms_setup'::regnamespace)
    AND NOT tgisinternal
  UNION ALL
  SELECT concat_ws('|','column',attrelid::regclass,attname,format_type(atttypid,atttypmod),attnotnull,pg_get_expr(adbin,adrelid))
    FROM pg_attribute LEFT JOIN pg_attrdef ON attrelid=adrelid AND attnum=adnum
    WHERE attrelid IN (SELECT oid FROM pg_class WHERE relnamespace='wms_setup'::regnamespace AND relkind='r')
     AND attnum>0 AND NOT attisdropped
 ) definitions;
 IF obj_description('wms_setup'::regnamespace,'pg_namespace') IS DISTINCT FROM 'warehouse queue v3 '||stamp
 THEN RAISE EXCEPTION 'Queue definition changed'; END IF;
END
$resume$;
GRANT EXECUTE ON FUNCTION wms_setup.provision(uuid,integer,text) TO warehouse_provisioner;
GRANT USAGE ON SCHEMA wms_setup TO kitstak_auth,warehouse_provisioner;
GRANT INSERT(org_id,warehouse), SELECT(id,org_id,state,warehouse_code) ON wms_setup.jobs TO kitstak_auth;
COMMIT;
