-- Shared, transaction-local catalog check for the offline fixture.
CREATE FUNCTION pg_temp.dispatch_state() RETURNS text LANGUAGE plpgsql AS $verify$
DECLARE
  ns oid;
  signature text;
  total int;
BEGIN
  IF current_user<>'postgres' OR session_user<>current_user OR NOT (
    (inet_server_addr() IS NULL AND coalesce(current_setting('kitstak.billing_fixture',true),'')='synthetic')
    OR coalesce(current_setting('kitstak.billing_dispatch_review',true),'')='approved')
  THEN RAISE EXCEPTION 'Reviewed owner session required'; END IF;
  IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='kitstak_billing_dispatch' AND rolcanlogin AND NOT
    (rolinherit OR rolsuper OR rolbypassrls OR rolreplication OR rolcreatedb OR rolcreaterole))
    OR EXISTS(SELECT FROM pg_auth_members WHERE member='kitstak_billing_dispatch'::regrole
         OR (roleid='kitstak_billing_dispatch'::regrole AND NOT(member=current_user::regrole AND admin_option AND NOT inherit_option AND NOT set_option)))
    OR EXISTS(SELECT FROM pg_namespace WHERE nspowner='kitstak_billing_dispatch'::regrole)
    OR EXISTS(SELECT FROM pg_class WHERE relowner='kitstak_billing_dispatch'::regrole)
    OR EXISTS(SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='core' AND c.relkind IN ('r','p') AND
       (has_table_privilege('kitstak_billing_dispatch',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
       OR has_any_column_privilege('kitstak_billing_dispatch',c.oid,'SELECT,INSERT,UPDATE,REFERENCES')))
    THEN RAISE EXCEPTION 'Unexpected dispatch authority'; END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('kitstak-billing-drain',0))
    THEN RAISE EXCEPTION 'Billing work in flight'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('kitstak-billing-dispatch-ddl',0));
  ns:=to_regnamespace('kitstak_billing_worker');
  IF ns IS NULL THEN RETURN 'absent'; END IF;
  IF NOT EXISTS(SELECT FROM pg_namespace WHERE oid=ns AND nspowner=current_user::regrole)
    OR NOT EXISTS(SELECT FROM pg_class WHERE relnamespace=ns AND relname='progress'
      AND relkind='r' AND relowner=current_user::regrole AND relrowsecurity)
    OR EXISTS(SELECT FROM pg_trigger WHERE tgrelid IN (SELECT oid FROM pg_class WHERE relnamespace=ns))
    OR EXISTS(SELECT FROM pg_policy WHERE polrelid IN (SELECT oid FROM pg_class WHERE relnamespace=ns))
    OR EXISTS(SELECT FROM pg_inherits i JOIN pg_class c ON c.oid IN (i.inhparent,i.inhrelid) WHERE c.relnamespace=ns)
  THEN RAISE EXCEPTION 'Unexpected billing ownership or table'; END IF;
  LOCK TABLE kitstak_billing_worker.progress,kitstak_billing_worker.deferred,kitstak_billing_worker.quarantine IN ACCESS EXCLUSIVE MODE;
  -- Include effective direct ACLs, full function definitions, table layout, defaults,
  -- indexes, constraints and owner identities. The cursor contents are mutable.
  SELECT encode(sha256(convert_to(replace(jsonb_build_array(
    (SELECT nspacl::text FROM pg_namespace WHERE oid=ns),
    (SELECT jsonb_agg(jsonb_build_array(proname,proowner::regrole::text,proacl::text,
        replace(pg_get_functiondef(oid),chr(13),'')) ORDER BY proname) FROM pg_proc WHERE pronamespace=ns),
    (SELECT jsonb_agg(jsonb_build_array(relname,relkind,relacl::text,relowner::regrole::text,
        relrowsecurity,relforcerowsecurity,relpersistence,reloptions) ORDER BY relname)
        FROM pg_class WHERE relnamespace=ns),
    (SELECT jsonb_agg(jsonb_build_array(a.attname,a.atttypid::regtype::text,a.attnotnull,
        a.attacl::text,pg_get_expr(d.adbin,d.adrelid)) ORDER BY a.attrelid::regclass::text,a.attnum)
      FROM pg_attribute a LEFT JOIN pg_attrdef d ON a.attrelid=d.adrelid AND a.attnum=d.adnum
      WHERE a.attrelid IN ('kitstak_billing_worker.progress'::regclass,'kitstak_billing_worker.deferred'::regclass,'kitstak_billing_worker.quarantine'::regclass) AND a.attnum>0),
    (SELECT jsonb_agg(pg_get_constraintdef(oid) ORDER BY conname) FROM pg_constraint WHERE connamespace=ns),
    (SELECT jsonb_agg(indexdef ORDER BY indexname) FROM pg_indexes WHERE schemaname='kitstak_billing_worker')
  )::text,chr(13),''),'UTF8')),'hex') INTO signature;
  IF (SELECT count(*) FROM kitstak_billing_worker.progress)<>1
    OR NOT EXISTS(SELECT FROM kitstak_billing_worker.progress WHERE singleton)
  THEN RAISE EXCEPTION 'Missing billing cursor'; END IF;
  SELECT count(*) INTO total FROM pg_proc WHERE pronamespace=ns;
  IF total=4 AND signature='3da8d90678b4a509187ac67658c7094e6732199f96c6f9d0858e7d402c698ccc' THEN RETURN 'active'; END IF;
  IF total=0 AND signature='53ed149bdf15c216cdf83e1311f92adb2dfc8931f9019060dd849bbbeb386115' THEN RETURN 'suspended'; END IF;
  RAISE EXCEPTION 'Billing definition or grant drift';
END;
$verify$;
