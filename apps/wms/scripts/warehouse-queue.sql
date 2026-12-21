-- Apply once as the Core owner. The worker must be a separate direct login.
BEGIN;
SET LOCAL search_path = pg_catalog;
DO $check$
BEGIN
 IF current_user<>session_user OR current_user ~ '^kitstak_' OR
   current_user IS DISTINCT FROM (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='core.role_enabled(uuid,text)'::regprocedure
     AND prosecdef AND proconfig=ARRAY['search_path=pg_catalog']
     AND encode(sha256(convert_to(replace(prosrc,chr(13),''),'UTF8')),'hex')='15b91c372be33c48c9c1c6f6e219a96113a030d0c1c2b3f0bfd87ef5d11a3eb9')
   OR has_function_privilege('public','core.role_enabled(uuid,text)','EXECUTE')
   OR current_user='warehouse_provisioner'
   OR has_schema_privilege('warehouse_provisioner','core','CREATE')
   OR has_function_privilege('warehouse_provisioner','core.role_enabled(uuid,text)','EXECUTE')
   OR EXISTS(SELECT FROM pg_class c WHERE c.relnamespace='core'::regnamespace AND c.relkind IN ('r','p','v')
      AND (has_any_column_privilege('warehouse_provisioner',c.oid,'SELECT,INSERT,UPDATE')
        OR has_table_privilege('warehouse_provisioner',c.oid,'DELETE,TRUNCATE,TRIGGER')))
   OR NOT EXISTS(SELECT FROM pg_roles WHERE rolname='warehouse_provisioner' AND rolcanlogin
      AND NOT (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication))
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
   OR has_database_privilege('kitstak_wms',current_database(),'CREATE')
   OR has_database_privilege('kitstak_auth',current_database(),'CREATE')
   THEN RAISE EXCEPTION 'Unexpected warehouse role configuration'; END IF;
END
$check$;
CREATE SCHEMA wms_setup;
REVOKE ALL ON SCHEMA wms_setup FROM PUBLIC;
CREATE TABLE wms_setup.jobs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 org_id uuid NOT NULL,
 actor uuid NOT NULL DEFAULT nullif(current_setting('core.actor_id',true),'')::uuid,
 warehouse jsonb,
 state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','running','done','failed','cancelled')),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 touched_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 generation integer NOT NULL DEFAULT 0 CHECK (generation BETWEEN 0 AND 3),
 warehouse_code text,
 CHECK ((state IN ('queued','running')) = (warehouse IS NOT NULL)),
 CHECK ((state='done') = (warehouse_code IS NOT NULL)),
 CHECK (warehouse IS NULL OR (jsonb_typeof(warehouse)='object' AND octet_length(warehouse::text)<=16384))
);
CREATE UNIQUE INDEX one_pending ON wms_setup.jobs(org_id) WHERE state IN ('queued','running');
CREATE INDEX ready ON wms_setup.jobs(created_at) WHERE state IN ('queued','running');
CREATE TABLE wms_setup.events (
 job uuid NOT NULL REFERENCES wms_setup.jobs,
 generation integer NOT NULL,
 event text NOT NULL CHECK (event IN ('claimed','reclaimed','done','failed','cancelled','exhausted','retry')),
 at timestamptz NOT NULL DEFAULT clock_timestamp(),
 operator_name name NOT NULL DEFAULT session_user,
 PRIMARY KEY(job,generation,event)
);
CREATE TABLE wms_setup.inflight(job uuid PRIMARY KEY REFERENCES wms_setup.jobs, generation integer NOT NULL);
ALTER TABLE wms_setup.inflight ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA wms_setup FROM PUBLIC;
DO $check$
BEGIN
 IF EXISTS(SELECT FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
   WHERE c.relnamespace='wms_setup'::regnamespace AND a.grantee<>c.relowner)
 OR EXISTS(SELECT FROM pg_namespace n CROSS JOIN LATERAL aclexplode(n.nspacl) a
   WHERE n.nspname='wms_setup' AND a.grantee<>n.nspowner)
 THEN RAISE EXCEPTION 'Unexpected inherited default grants'; END IF;
END
$check$;
ALTER TABLE wms_setup.jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE wms_setup.events ENABLE ROW LEVEL SECURITY;
CREATE POLICY request_actor ON wms_setup.jobs FOR ALL TO kitstak_auth
 USING (session_user='kitstak_wms' AND current_user='kitstak_auth'
   AND actor=nullif(current_setting('core.actor_id',true),'')::uuid AND EXISTS (
     SELECT FROM core.member m WHERE m.organization_id=org_id AND m.user_id=actor
       AND m.role ~ '(^|,)[[:space:]]*(owner|admin)[[:space:]]*(,|$)' AND m.role !~* '(^|,)[[:space:]]*deactivated:'));
GRANT USAGE ON SCHEMA wms_setup TO kitstak_auth;
GRANT INSERT(org_id,warehouse), SELECT(id,org_id,state,warehouse_code) ON wms_setup.jobs TO kitstak_auth;
-- The worker cannot submit, change the actor or organization, or reopen terminal jobs.
GRANT USAGE ON SCHEMA wms_setup TO warehouse_provisioner;
GRANT SELECT,UPDATE(state,touched_at,generation,warehouse,warehouse_code) ON wms_setup.jobs TO warehouse_provisioner;
CREATE POLICY operator_read ON wms_setup.jobs FOR SELECT TO warehouse_provisioner
 USING (session_user='warehouse_provisioner' AND state IN ('queued','running'));
CREATE POLICY operator_update ON wms_setup.jobs FOR UPDATE TO warehouse_provisioner
 USING (session_user='warehouse_provisioner' AND state IN ('queued','running'))
 WITH CHECK (session_user='warehouse_provisioner');
-- Terminal receipts must be visible for UPDATE ... RETURNING. They contain no payload.
CREATE POLICY operator_receipt ON wms_setup.jobs FOR SELECT TO warehouse_provisioner
 USING (session_user='warehouse_provisioner' AND warehouse IS NULL);
-- The only path from the operator to Core. No supplied actor, org or SQL identifiers.
-- The queue and functions are Core-owned. The worker cannot write Core tables.
CREATE FUNCTION wms_setup.provision(ticket uuid, attempt integer, phase text)
RETURNS TABLE(org uuid, person uuid, organization_name text, display_name text, mailbox text, assignment text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $provision$
DECLARE
 j wms_setup.jobs%ROWTYPE;
 target text;
 owner_id oid;
 ns oid;
 obj record;
 custodian constant oid:='warehouse_custodian'::regrole;
BEGIN
 IF session_user<>'warehouse_provisioner' OR phase IS NULL OR phase NOT IN ('check','register','activate')
 THEN RAISE EXCEPTION 'Invalid provisioning request'; END IF;
 SELECT * INTO STRICT j FROM wms_setup.jobs
 WHERE id=ticket AND generation=attempt AND generation>0 AND state='running' FOR UPDATE;
 org:=j.org_id;
 person:=j.actor;
 target:='wms_'||replace(j.org_id::text,'-','');
 SELECT o.name,u.name,u.email INTO STRICT organization_name,display_name,mailbox
 FROM core.member m JOIN core.organization o ON o.id=m.organization_id
 JOIN core."user" u ON u.id=m.user_id
 WHERE m.organization_id=j.org_id AND m.user_id=j.actor
   AND m.role ~ '(^|,)[[:space:]]*(owner|admin)[[:space:]]*(,|$)'
   AND m.role !~* '(^|,)[[:space:]]*deactivated:' FOR UPDATE OF m FOR SHARE OF o,u;
 -- 0063 deliberately denies a provisioner. Check both locked cutovers directly.
 PERFORM FROM core.role_cutover c WHERE c.org_id=j.org_id AND c.app='core' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Core cutover required'; END IF;
 PERFORM FROM core.role_cutover c WHERE c.org_id=j.org_id AND c.app='wms' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Warehouse cutover required'; END IF;
 PERFORM FROM core.member_roles r WHERE r.org_id=j.org_id AND r.user_id=j.actor AND r.app='core'
   AND r.template IN ('core.owner','core.admin') AND r.role_id IS NULL
   AND NOT EXISTS(SELECT FROM jsonb_each(r.scopes) s WHERE s.value<>'"all"'::jsonb) FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Active Core administrator required'; END IF;
 PERFORM FROM core.entitlements e WHERE e.org_id=j.org_id AND e.module='wms'
   AND (e.status='active' OR (e.status='trialing' AND (e.current_period_end IS NULL OR e.current_period_end>clock_timestamp()))) FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Warehouse entitlement required'; END IF;
 -- Initial warehouse only. No existing registry or additional warehouse may consume a seat.
 PERFORM FROM core.invitation LIMIT 0;
 PERFORM FROM core.billing_subscriptions b WHERE b.org_id=j.org_id FOR SHARE;
 IF EXISTS(SELECT FROM core.billing_subscriptions b WHERE b.org_id=j.org_id
    AND b.status IN ('active','trialing','past_due','unpaid')
    AND b.items @> '[{"product":"wms"}]'::jsonb AND coalesce(b.warehouses,0)<1)
 THEN RAISE EXCEPTION 'Warehouse allowance required'; END IF;
 IF phase='check' THEN
   IF to_regnamespace(target) IS NOT NULL OR EXISTS(SELECT FROM core.wms_tenants t WHERE t.org_id=j.org_id)
   THEN RAISE EXCEPTION 'Existing warehouse requires review'; END IF;
   RETURN NEXT;
   RETURN;
 END IF;
 SELECT nspowner INTO STRICT owner_id FROM pg_namespace WHERE nspname=target
   AND xmin=pg_current_xact_id()::xid;
 IF owner_id<>session_user::regrole OR NOT EXISTS(SELECT FROM pg_class c WHERE c.relnamespace=to_regnamespace(target)
    AND c.relname='warehouses' AND c.relowner=owner_id AND c.relrowsecurity AND c.relkind='r')
 THEN RAISE EXCEPTION 'Expected protected warehouse'; END IF;
 IF phase='register' THEN
   IF EXISTS(SELECT FROM core.member_roles r WHERE r.org_id=j.org_id AND r.app='wms')
   THEN RAISE EXCEPTION 'Existing grants require review'; END IF;
   INSERT INTO core.wms_tenants(org_id,schema_name,status) VALUES (j.org_id,target,'provisioning');
   PERFORM set_config('kitstak.role_actor',j.actor::text,true);
   INSERT INTO core.member_roles(org_id,user_id,app,template,scopes,granted_by)
   VALUES(j.org_id,j.actor,'wms','wms.admin','{"warehouse":"all","client":"all"}',j.actor);
   INSERT INTO wms_setup.inflight(job,generation) VALUES(j.id,j.generation);
 END IF;
 SELECT r.template INTO STRICT assignment FROM core.member_roles r
 WHERE r.org_id=j.org_id AND r.user_id=j.actor AND r.app='wms' AND r.template='wms.admin'
   AND r.role_id IS NULL AND r.granted_by=j.actor AND r.scopes='{"warehouse":"all","client":"all"}'::jsonb FOR SHARE;
 IF phase='activate' THEN
   -- Only a schema born in this transaction can be handed off. Never execute tenant code.
   ns:=to_regnamespace(target);
   IF NOT EXISTS (SELECT FROM wms_setup.inflight i WHERE i.job=j.id AND i.generation=j.generation)
      OR EXISTS(SELECT FROM pg_class c WHERE c.relnamespace=ns AND
        (c.relowner<>session_user::regrole OR c.relkind NOT IN ('r','p','S','i','I','v')
         OR c.relkind IN ('r','p') AND NOT c.relrowsecurity))
      OR EXISTS(SELECT FROM pg_proc p WHERE p.pronamespace=ns AND
         (p.proowner<>session_user::regrole OR p.prosecdef OR p.prokind<>'f'))
   THEN RAISE EXCEPTION 'Unexpected warehouse objects'; END IF;
   EXECUTE format('ALTER SCHEMA %I OWNER TO warehouse_custodian',target);
   FOR obj IN SELECT relname,relkind FROM pg_class WHERE relnamespace=ns AND relkind IN ('r','p','v')
   LOOP
     EXECUTE format('ALTER %s %I.%I OWNER TO warehouse_custodian',
       CASE WHEN obj.relkind='v' THEN 'VIEW' ELSE 'TABLE' END,target,obj.relname);
   END LOOP;
   FOR obj IN SELECT relname FROM pg_class WHERE relnamespace=ns AND relkind='S'
     AND relowner<>custodian
   LOOP
     EXECUTE format('ALTER SEQUENCE %I.%I OWNER TO warehouse_custodian',target,obj.relname);
   END LOOP;
   FOR obj IN SELECT oid::regprocedure AS signature FROM pg_proc WHERE pronamespace=ns
   LOOP
     EXECUTE format('ALTER FUNCTION %s OWNER TO warehouse_custodian',obj.signature);
   END LOOP;
   EXECUTE format('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA %I FROM PUBLIC',target);
   IF (SELECT nspowner FROM pg_namespace WHERE oid=ns)<>custodian
     OR has_schema_privilege(session_user,ns,'CREATE,USAGE')
     OR EXISTS(SELECT FROM pg_class c WHERE c.relnamespace=ns AND
       (c.relowner<>custodian OR CASE WHEN c.relkind='S' THEN has_sequence_privilege(session_user,c.oid,'SELECT,USAGE,UPDATE')
         WHEN c.relkind IN ('r','p','v') THEN has_any_column_privilege(session_user,c.oid,'SELECT,UPDATE,INSERT,REFERENCES')
           OR has_table_privilege(session_user,c.oid,'DELETE,TRUNCATE,TRIGGER') ELSE false END))
     OR EXISTS(SELECT FROM pg_proc p WHERE p.pronamespace=ns AND
       (p.proowner<>custodian OR has_function_privilege(session_user,p.oid,'EXECUTE')))
     OR EXISTS(SELECT FROM pg_type WHERE typnamespace=ns AND typowner<>custodian)
   THEN RAISE EXCEPTION 'Warehouse custody transfer incomplete'; END IF;
   UPDATE core.wms_tenants t SET status='active',provisioned_by=j.actor,provisioned_at=clock_timestamp()
    WHERE t.org_id=j.org_id AND t.schema_name=target AND t.status='provisioning'
      AND EXISTS(SELECT FROM wms_setup.inflight i WHERE i.job=j.id AND i.generation=j.generation);
   IF NOT FOUND THEN RAISE EXCEPTION 'Missing registration'; END IF;
 END IF;
 RETURN NEXT;
END
$provision$;
REVOKE ALL ON FUNCTION wms_setup.provision(uuid,integer,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION wms_setup.provision(uuid,integer,text) TO warehouse_provisioner;
-- Registration cannot commit without activation and a matching receipt.
CREATE FUNCTION wms_setup.guard_transition() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
 SET search_path=pg_catalog AS $transition$
DECLARE outcome text;
BEGIN
 IF NEW.state='running' AND NEW.generation=OLD.generation+1 AND OLD.state IN ('queued','running')
    AND NEW.warehouse IS NOT DISTINCT FROM OLD.warehouse AND
      (OLD.state='queued' OR OLD.touched_at<clock_timestamp()-interval '5 minutes') THEN
   outcome:=CASE WHEN OLD.generation=0 THEN 'claimed' ELSE 'reclaimed' END;
 ELSIF NEW.state='queued' AND OLD.state='running' AND NEW.generation=OLD.generation AND OLD.generation<3
    AND NEW.warehouse IS NOT DISTINCT FROM OLD.warehouse THEN
   outcome:='retry';
 ELSIF NEW.state IN ('failed','cancelled','done') AND NEW.generation=OLD.generation AND OLD.state IN ('queued','running') THEN
   IF NEW.state='done' AND NOT EXISTS(SELECT FROM wms_setup.inflight WHERE job=OLD.id AND generation=OLD.generation)
   THEN RAISE EXCEPTION 'Invalid completion'; END IF;
   outcome:=CASE WHEN NEW.state='failed' AND NEW.generation=3 THEN 'exhausted' ELSE NEW.state END;
 ELSIF session_user=current_user AND (to_jsonb(NEW)-'touched_at')=(to_jsonb(OLD)-'touched_at') THEN
   RETURN NEW;
 ELSE RAISE EXCEPTION 'Invalid job transition'; END IF;
 NEW.touched_at:=clock_timestamp();
 INSERT INTO wms_setup.events(job,generation,event) VALUES(NEW.id,NEW.generation,outcome);
 RETURN NEW;
END
$transition$;
REVOKE ALL ON FUNCTION wms_setup.guard_transition() FROM PUBLIC;
CREATE TRIGGER guard_transition BEFORE UPDATE ON wms_setup.jobs
 FOR EACH ROW EXECUTE FUNCTION wms_setup.guard_transition();
CREATE FUNCTION wms_setup.require_receipt() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
 SET search_path=pg_catalog AS $receipt$
BEGIN
 IF NOT EXISTS(SELECT FROM wms_setup.jobs j JOIN core.wms_tenants t ON j.org_id=t.org_id
   JOIN wms_setup.events e ON e.job=j.id AND e.generation=j.generation AND e.event='done'
   WHERE j.id=NEW.job AND j.generation=NEW.generation AND j.state='done'
     AND t.status='active' AND t.provisioned_by=j.actor)
 THEN RAISE EXCEPTION 'Incomplete warehouse transaction'; END IF;
 DELETE FROM wms_setup.inflight WHERE job=NEW.job;
 RETURN NULL;
END
$receipt$;
REVOKE ALL ON FUNCTION wms_setup.require_receipt() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER require_receipt AFTER INSERT ON wms_setup.inflight
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION wms_setup.require_receipt();
DO $acl$
BEGIN
 IF EXISTS(SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a
   WHERE p.pronamespace='wms_setup'::regnamespace AND a.grantee<>p.proowner
     AND (p.proname<>'provision' OR a.grantee<>'warehouse_provisioner'::regrole OR a.is_grantable))
 THEN RAISE EXCEPTION 'Unexpected procedure grants'; END IF;
END
$acl$;
-- Keep the installation stamp with the private schema. Resume checks it before restoring access.
DO $install$
DECLARE stamp text;
BEGIN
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
 EXECUTE format('COMMENT ON SCHEMA wms_setup IS %L','warehouse queue v3 '||stamp);
END
$install$;
COMMIT;
