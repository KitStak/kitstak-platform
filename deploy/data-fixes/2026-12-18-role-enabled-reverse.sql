-- 2026-12-18. Reviewed executor only, via deploy/with-prod-db.mjs.
-- Prefer application fallback with 0063 retained. This inverse reopens PUBLIC
-- access to the prior unscoped implementation. Stop traffic first. Require
-- separate approval of this consequence and all DIRECTIVE 6.10 checks.
-- Only the independent executor may supply KITSTAK_PUBLIC_ROLLBACK=approved
-- and PGSSLROOTCERT pointing to the approved CA. The helper pins the target,
-- sets the approval in the same psql session and stops on the first error.
-- Run: node deploy/with-prod-db.mjs node deploy/core-roles/reverse-0063.mjs
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='15s';
SET LOCAL search_path=pg_catalog;
DO $reverse$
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
  migration constant text:='0063_role_enabled_privileges';
BEGIN
  LOCK TABLE drizzle.__kitstak_db_migrations IN SHARE ROW EXCLUSIVE MODE;
  IF current_setting('kitstak.allow_public_role_enabled_rollback',true) IS DISTINCT FROM 'approved'
     OR current_user::regrole<>owner_id THEN
    RAISE EXCEPTION 'Owner and explicit PUBLIC rollback approval required';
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
  IF NOT EXISTS (SELECT FROM drizzle.__kitstak_db_migrations WHERE tag=migration) THEN
    IF NOT EXISTS (SELECT FROM pg_proc WHERE oid=fn AND obj_description(oid,'pg_proc') IS NULL
        AND encode(sha256(convert_to(replace(prosrc,chr(13),''),'UTF8')),'hex')='3c96ade20cf561d9799f8cd92529152e15ba8e2be417cf56615ad00ff19e305a') THEN
      RAISE EXCEPTION 'Unknown state without journal entry';
    END IF;
  ELSE
  SELECT encode(sha256(convert_to(replace(prosrc,chr(13),''),'UTF8')),'hex') INTO stamp
    FROM pg_proc WHERE oid=fn AND prosecdef AND proconfig=ARRAY['search_path=pg_catalog']
      AND provolatile='s' AND prorettype='boolean'::regtype AND NOT proisstrict AND NOT proleakproof
      AND prolang=(SELECT oid FROM pg_language WHERE lanname='sql');
  IF stamp IS DISTINCT FROM '15b91c372be33c48c9c1c6f6e219a96113a030d0c1c2b3f0bfd87ef5d11a3eb9' THEN
    RAISE EXCEPTION 'Unexpected Core 0063 implementation';
  END IF;
    IF scoped IS NOT NULL THEN expected:=array_append(expected,scoped); END IF;
  IF EXISTS (SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
             WHERE p.oid=fn AND (a.grantee<>ALL(expected) OR a.is_grantable OR a.grantor<>owner_id))
     OR EXISTS (SELECT FROM unnest(expected) e WHERE NOT EXISTS (
          SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
           WHERE p.oid=fn AND a.grantee=e AND a.privilege_type='EXECUTE')) THEN
    RAISE EXCEPTION 'Unexpected direct function ACL';
  END IF;
    IF scoped IS NOT NULL THEN expected:=array_remove(expected,scoped); END IF;
    IF obj_description(fn,'pg_proc') IS DISTINCT FROM 'KitStak 0063 '||stamp
       OR NOT EXISTS (SELECT FROM drizzle.__kitstak_db_migrations WHERE tag=migration AND hash='250bfcbea51af18f7764eb2a0012565aa163435c7e785d825b1dc1ada79dfeb3')
       OR EXISTS (SELECT FROM drizzle.__kitstak_db_migrations WHERE tag>migration) THEN
      RAISE EXCEPTION 'Unexpected migration, role or grant drift';
    END IF;
    IF scoped IS NOT NULL THEN
      REVOKE EXECUTE ON FUNCTION core.role_enabled(uuid,text) FROM kitstak_scoped;
    END IF;
    EXECUTE $definition$
CREATE OR REPLACE FUNCTION core.role_enabled(tenant uuid,product text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
  SELECT EXISTS(SELECT FROM core.role_cutover WHERE org_id=tenant AND app=product
    AND CASE current_setting('role',true)
      WHEN 'crew_app' THEN product='crew' AND tenant::text=current_setting('crew.org_id',true)
      WHEN 'pulse_app' THEN product='pulse' AND tenant::text=current_setting('pulse.org_id',true)
      WHEN 'ledger_app' THEN product='ledger' AND tenant::text=current_setting('ledger.org_id',true)
      ELSE true END)
$fn$;
    $definition$;
    COMMENT ON FUNCTION core.role_enabled(uuid,text) IS NULL;
    GRANT EXECUTE ON FUNCTION core.role_enabled(uuid,text) TO PUBLIC;
    DELETE FROM drizzle.__kitstak_db_migrations WHERE tag=migration
      AND hash='250bfcbea51af18f7764eb2a0012565aa163435c7e785d825b1dc1ada79dfeb3';
    IF NOT FOUND OR EXISTS (SELECT FROM drizzle.__kitstak_db_migrations WHERE tag=migration) THEN
      RAISE EXCEPTION '0063 journal reversal mismatch';
    END IF;
    RAISE NOTICE 'Restored original 0050 definition and PUBLIC grant';
  END IF;
  expected:=array_append(expected,0::oid);
  IF EXISTS (SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
             WHERE p.oid=fn AND (a.grantee<>ALL(expected) OR a.is_grantable OR a.grantor<>owner_id))
     OR EXISTS (SELECT FROM unnest(expected) e WHERE NOT EXISTS (
          SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
           WHERE p.oid=fn AND a.grantee=e AND a.privilege_type='EXECUTE')) THEN
    RAISE EXCEPTION 'Unexpected direct function ACL';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_proc WHERE oid=fn
      AND prosecdef AND proconfig=ARRAY['search_path=pg_catalog']
      AND provolatile='s' AND prorettype='boolean'::regtype AND NOT proisstrict AND NOT proleakproof
      AND prolang=(SELECT oid FROM pg_language WHERE lanname='sql')
      AND obj_description(fn,'pg_proc') IS NULL AND encode(sha256(convert_to(replace(prosrc,chr(13),''),'UTF8')),'hex')='3c96ade20cf561d9799f8cd92529152e15ba8e2be417cf56615ad00ff19e305a') THEN
    RAISE EXCEPTION 'Unexpected restored implementation';
  END IF;
END
$reverse$;
COMMIT;
