-- 2026-12-18. pnpm --filter @kitstak/db db:migrate runs this as one transaction.
-- Only accept the original 0050 body and the known direct grants. The function
-- comment pins the implementation. Independently recheck the exact current ACL
-- and service graph so later app grants and runtime installation are supported.
DO $guard$
DECLARE
  fn constant oid:='core.role_enabled(uuid,text)'::regprocedure;
  owner_id constant oid:=(SELECT proowner FROM pg_proc WHERE oid=fn);
  scoped constant oid:=to_regrole('kitstak_scoped');
  services constant text[]:=ARRAY['kitstak_portal','kitstak_crm','kitstak_wms','kitstak_projects',
                                   'kitstak_crew','kitstak_ledger','kitstak_pulse'];
  expected oid[]:=ARRAY[owner_id];
  g text;
  svc text;
  stamp text;
  existing text:=obj_description(fn,'pg_proc');
BEGIN
  IF current_user::regrole<>owner_id OR NOT EXISTS (SELECT FROM pg_proc WHERE oid=fn AND prosecdef
      AND proconfig=ARRAY['search_path=pg_catalog'] AND provolatile='s' AND prorettype='boolean'::regtype
      AND prolang=(SELECT oid FROM pg_language WHERE lanname='sql')) THEN
    RAISE EXCEPTION 'Expected core function owner and configuration';
  END IF;
  IF scoped IS NOT NULL THEN
    IF NOT EXISTS (SELECT FROM pg_roles WHERE oid=scoped AND NOT rolcanlogin AND rolinherit
       AND NOT (rolsuper OR rolbypassrls OR rolreplication OR rolcreatedb OR rolcreaterole)
       AND shobj_description(oid,'pg_authid')='KitStak restricted service v1')
       OR EXISTS (SELECT FROM pg_auth_members WHERE member=scoped)
       OR EXISTS (SELECT FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member WHERE m.roleid=scoped
           AND NOT (m.admin_option AND NOT m.inherit_option AND NOT m.set_option AND m.grantor=10 AND m.member=owner_id)
           AND (r.rolname<>ALL(services) OR m.admin_option OR NOT m.inherit_option OR m.set_option)) THEN
      RAISE EXCEPTION 'Unexpected service group or incoming grant';
    END IF;
    FOREACH svc IN ARRAY services LOOP
      IF NOT EXISTS (SELECT FROM pg_roles r JOIN pg_auth_members m ON m.member=r.oid
          WHERE r.rolname=svc AND m.roleid=scoped AND m.inherit_option AND NOT m.set_option AND NOT m.admin_option
            AND r.rolcanlogin AND r.rolinherit AND NOT (r.rolsuper OR r.rolbypassrls OR r.rolreplication OR r.rolcreatedb OR r.rolcreaterole)
            AND shobj_description(r.oid,'pg_authid')='KitStak restricted service v1')
          OR EXISTS (SELECT FROM pg_auth_members m WHERE m.roleid=to_regrole(svc)
             AND NOT (m.admin_option AND NOT m.inherit_option AND NOT m.set_option AND m.grantor=10 AND m.member=owner_id)) THEN
        RAISE EXCEPTION 'Missing or unexpected service identity';
      END IF;
    END LOOP;
  ELSIF EXISTS (SELECT FROM pg_roles WHERE rolname=ANY(services)) THEN
    RAISE EXCEPTION 'Incomplete service group';
  END IF;
  FOREACH g IN ARRAY ARRAY['crew_app','ledger_app','pulse_app'] LOOP
    IF to_regrole(g) IS NULL THEN CONTINUE; END IF;
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname=g AND NOT (rolcanlogin OR rolsuper OR rolbypassrls
          OR rolcreatedb OR rolcreaterole OR rolreplication))
       OR EXISTS (SELECT FROM pg_auth_members WHERE member=to_regrole(g))
       OR EXISTS (SELECT FROM pg_auth_members m WHERE m.roleid=to_regrole(g)
          AND NOT (m.admin_option AND NOT m.inherit_option AND NOT m.set_option AND m.grantor=10 AND m.member=owner_id)
          AND NOT (m.member=owner_id AND m.set_option AND NOT m.inherit_option AND NOT m.admin_option)
          AND NOT (scoped IS NOT NULL AND m.member=to_regrole('kitstak_'||split_part(g,'_',1))
            AND m.inherit_option AND m.set_option AND NOT m.admin_option)) THEN
      RAISE EXCEPTION 'Unexpected guard or incoming grant';
    END IF;
    expected:=array_append(expected,to_regrole(g)::oid);
  END LOOP;
  IF existing IS NOT NULL THEN
  SELECT encode(sha256(convert_to(replace(prosrc,chr(13),''),'UTF8')),'hex') INTO stamp
    FROM pg_proc WHERE oid=fn AND prosecdef AND proconfig=ARRAY['search_path=pg_catalog']
      AND provolatile='s' AND prorettype='boolean'::regtype AND NOT proisstrict AND NOT proleakproof
      AND prolang=(SELECT oid FROM pg_language WHERE lanname='sql');
  IF stamp IS DISTINCT FROM '15b91c372be33c48c9c1c6f6e219a96113a030d0c1c2b3f0bfd87ef5d11a3eb9' THEN
    RAISE EXCEPTION 'Unexpected Core 0063 implementation';
  END IF;
    IF existing IS DISTINCT FROM 'KitStak 0063 '||stamp OR has_function_privilege('public',fn,'EXECUTE') THEN
      RAISE EXCEPTION 'Unknown annotation or drift since 0063';
    END IF;
    IF scoped IS NOT NULL THEN expected:=array_append(expected,scoped); END IF;
  IF EXISTS (SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
             WHERE p.oid=fn AND (a.grantee<>ALL(expected) OR a.is_grantable OR a.grantor<>owner_id))
     OR EXISTS (SELECT FROM unnest(expected) e WHERE NOT EXISTS (
          SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
           WHERE p.oid=fn AND a.grantee=e AND a.privilege_type='EXECUTE')) THEN
    RAISE EXCEPTION 'Unexpected direct function ACL';
  END IF;
    RAISE NOTICE '0063 already installed';
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_proc WHERE oid=fn AND encode(sha256(convert_to(replace(prosrc,chr(13),''),'UTF8')),'hex')='3c96ade20cf561d9799f8cd92529152e15ba8e2be417cf56615ad00ff19e305a') THEN
    RAISE EXCEPTION 'Expected unmodified 0050 implementation';
  END IF;
  expected:=array_append(expected,0::oid);
  IF EXISTS (SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
             WHERE p.oid=fn AND (a.grantee<>ALL(expected) OR a.is_grantable OR a.grantor<>owner_id))
     OR EXISTS (SELECT FROM unnest(expected) e WHERE NOT EXISTS (
          SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
           WHERE p.oid=fn AND a.grantee=e AND a.privilege_type='EXECUTE')) THEN
    RAISE EXCEPTION 'Unexpected direct function ACL';
  END IF;
  expected:=array_remove(expected,0::oid);
  EXECUTE $definition$
CREATE OR REPLACE FUNCTION core.role_enabled(tenant uuid,product text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
  WITH caller AS (
    SELECT coalesce(nullif(current_setting('role',true),'none'),session_user::text) AS actor
  )
  SELECT EXISTS(SELECT FROM core.role_cutover CROSS JOIN caller WHERE org_id=tenant AND app=product
    AND CASE
      WHEN actor=current_user::text THEN true
      WHEN actor='crew_app' THEN product='crew' AND tenant::text=current_setting('crew.org_id',true)
      WHEN actor='pulse_app' THEN product='pulse' AND tenant::text=current_setting('pulse.org_id',true)
      WHEN actor='ledger_app' THEN product='ledger' AND tenant::text=current_setting('ledger.org_id',true)
      WHEN actor IN ('kitstak_portal','kitstak_crm','kitstak_wms','kitstak_projects',
                     'kitstak_crew','kitstak_ledger','kitstak_pulse')
        THEN tenant::text=current_setting('core.org_id',true)
      ELSE false END)
$fn$;
  $definition$;
  IF scoped IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION core.role_enabled(uuid,text) TO kitstak_scoped;
    expected:=array_append(expected,scoped);
  END IF;
  REVOKE EXECUTE ON FUNCTION core.role_enabled(uuid,text) FROM PUBLIC;
  IF EXISTS (SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
             WHERE p.oid=fn AND (a.grantee<>ALL(expected) OR a.is_grantable OR a.grantor<>owner_id))
     OR EXISTS (SELECT FROM unnest(expected) e WHERE NOT EXISTS (
          SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
           WHERE p.oid=fn AND a.grantee=e AND a.privilege_type='EXECUTE')) THEN
    RAISE EXCEPTION 'Unexpected direct function ACL';
  END IF;
  IF scoped IS NOT NULL AND EXISTS(SELECT FROM unnest(services) s WHERE
      NOT has_function_privilege(s,fn,'EXECUTE') OR NOT has_schema_privilege(s,'core','USAGE')) THEN
    RAISE EXCEPTION 'Service cannot reach activation function';
  END IF;
  SELECT encode(sha256(convert_to(replace(prosrc,chr(13),''),'UTF8')),'hex') INTO stamp
    FROM pg_proc WHERE oid=fn AND prosecdef AND proconfig=ARRAY['search_path=pg_catalog']
      AND provolatile='s' AND prorettype='boolean'::regtype AND NOT proisstrict AND NOT proleakproof
      AND prolang=(SELECT oid FROM pg_language WHERE lanname='sql');
  IF stamp IS DISTINCT FROM '15b91c372be33c48c9c1c6f6e219a96113a030d0c1c2b3f0bfd87ef5d11a3eb9' THEN
    RAISE EXCEPTION 'Unexpected Core 0063 implementation';
  END IF;
  EXECUTE format('COMMENT ON FUNCTION core.role_enabled(uuid,text) IS %L','KitStak 0063 '||stamp);
  RAISE NOTICE 'Removed PUBLIC execution and restricted lookup to the active tenant';
END
$guard$;
