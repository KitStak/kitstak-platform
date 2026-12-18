-- Disposable ks_guard clone of the pre-0063 seven-app database only.
-- psql -X -v ON_ERROR_STOP=1 -f deploy/core-roles/role-enabled-synthetic.sql
-- All role and fixture setup is uncommitted. Stop on error, never run on a service.
BEGIN;
SET LOCAL statement_timeout='30s';
SET LOCAL lock_timeout='3s';
DO $fixture$
DECLARE
  app text;
  first_org uuid:=gen_random_uuid();
  second_org uuid:=gen_random_uuid();
  disabled_org uuid:=gen_random_uuid();
  org uuid;
  actor uuid:=gen_random_uuid();
BEGIN
  IF current_database()<>'ks_guard' OR current_user<>'postgres' OR inet_server_addr() IS NOT NULL
     OR current_setting('listen_addresses')<>'' OR current_setting('shared_preload_libraries')<>''
     OR EXISTS (SELECT FROM pg_foreign_server) OR EXISTS (SELECT FROM pg_subscription)
     OR EXISTS (SELECT FROM pg_roles WHERE rolname LIKE 'kitstak_%')
     OR NOT has_function_privilege('public','core.role_enabled(uuid,text)','EXECUTE') THEN
    RAISE EXCEPTION 'Requires a fresh isolated test clone';
  END IF;
  PERFORM set_config('fixture.a',first_org::text,true),set_config('fixture.b',second_org::text,true),
    set_config('fixture.c',disabled_org::text,true),set_config('fixture.actor',actor::text,true);
  CREATE ROLE kitstak_scoped NOLOGIN INHERIT;
  COMMENT ON ROLE kitstak_scoped IS 'KitStak restricted service v1';
  FOREACH app IN ARRAY ARRAY['portal','wms','crm','projects','crew','ledger','pulse'] LOOP
    EXECUTE format('CREATE ROLE %I LOGIN PASSWORD NULL INHERIT','kitstak_'||app);
    EXECUTE format('COMMENT ON ROLE %I IS %L','kitstak_'||app,'KitStak restricted service v1');
    EXECUTE format('GRANT kitstak_scoped TO %I WITH INHERIT TRUE, SET FALSE','kitstak_'||app);
    IF app IN ('crew','ledger','pulse') THEN
      EXECUTE format('GRANT %I TO %I WITH INHERIT TRUE, SET TRUE',app||'_app','kitstak_'||app);
    END IF;
  END LOOP;
  FOREACH app IN ARRAY ARRAY['kitstak_auth','crm_app','pm_app','kitstak_release_ro','anon','authenticated'] LOOP
    EXECUTE format('CREATE ROLE %I NOLOGIN',app);
    EXECUTE format('GRANT USAGE ON SCHEMA core TO %I',app);
  END LOOP;
  GRANT USAGE ON SCHEMA core TO kitstak_scoped;
  GRANT SELECT ON core.member_roles,core.member TO kitstak_scoped;
  GRANT UPDATE(role) ON core.member TO kitstak_wms;
  CREATE POLICY synthetic_lookup ON core.member_roles FOR SELECT TO kitstak_scoped
    USING(org_id::text=current_setting('core.org_id',true));
  CREATE POLICY synthetic_members ON core.member TO kitstak_scoped
    USING(organization_id::text=current_setting('core.org_id',true));
  INSERT INTO core."user"(id,name,email,email_verified,created_at,updated_at)
    VALUES(actor,'fixture',actor::text||'@example.invalid',true,now(),now());
  FOREACH org IN ARRAY ARRAY[first_org,second_org,disabled_org] LOOP
    INSERT INTO core.organization(id,name,slug,created_at) VALUES(org,'fixture',org::text,now());
    DELETE FROM core.role_cutover WHERE org_id=org;
    IF org<>disabled_org THEN
      INSERT INTO core.role_cutover(org_id,app) SELECT org,v FROM unnest(ARRAY['core','crm','projects','wms','crew','ledger','pulse']) v;
    END IF;
    INSERT INTO core.member(id,organization_id,user_id,role,created_at) VALUES(gen_random_uuid(),org,actor,'owner',now());
  END LOOP;
END $fixture$;
SET LOCAL ROLE ks_restore;
\ir ../../packages/db/drizzle/0063_role_enabled_privileges.sql
DO $owner$
BEGIN
 IF NOT core.role_enabled(current_setting('fixture.a')::uuid,'core')
    OR core.role_enabled(current_setting('fixture.c')::uuid,'core') THEN
   RAISE EXCEPTION 'Owner lookup failed';
 END IF;
END $owner$;
RESET ROLE;
DO $test$
DECLARE
 app text; product text; key text; denied text;
 a uuid:=current_setting('fixture.a')::uuid;
 b uuid:=current_setting('fixture.b')::uuid;
 c uuid:=current_setting('fixture.c')::uuid;
 actor uuid:=current_setting('fixture.actor')::uuid;
BEGIN
 FOREACH app IN ARRAY ARRAY['portal','wms','crm','projects','crew','ledger','pulse','crew_app','ledger_app','pulse_app'] LOOP
   IF app LIKE '%_app' THEN
     product:=split_part(app,'_',1);
     key:=product||'.org_id';
     EXECUTE format('SET LOCAL ROLE %I',app);
   ELSE
     product:=CASE WHEN app='portal' THEN 'core' ELSE app END;
     key:='core.org_id';
     EXECUTE format('SET LOCAL SESSION AUTHORIZATION %I','kitstak_'||app);
     IF current_setting('role')<>'none' OR session_user<>'kitstak_'||app THEN
       RAISE EXCEPTION 'Expected direct service identity';
     END IF;
   END IF;
   PERFORM set_config(key,'',true);
   IF core.role_enabled(a,product) THEN RAISE EXCEPTION 'Missing scope allowed'; END IF;
   PERFORM set_config(key,a::text,true);
   IF NOT core.role_enabled(a,product) OR core.role_enabled(b,product)
      OR (app LIKE '%_app' AND core.role_enabled(a,'core')) THEN RAISE EXCEPTION 'Scope mismatch'; END IF;
   IF app NOT LIKE '%_app' AND NOT EXISTS (SELECT FROM core.member_roles mr WHERE mr.org_id=a
       AND mr.user_id=actor AND mr.app='core' AND core.role_enabled(mr.org_id,mr.app)
       AND mr.template IN ('core.owner','core.billing')
       AND NOT EXISTS(SELECT FROM jsonb_each(mr.scopes) d WHERE d.value<>'"all"'::jsonb)) THEN
     RAISE EXCEPTION 'Shared assignment or billing marker failed';
   END IF;
   IF app='wms' THEN
     PERFORM role FROM core.member WHERE organization_id=a AND user_id=actor
       AND lower(role) !~ '(^|,)[[:space:]]*deactivated:' AND core.role_enabled(a,'wms') FOR UPDATE;
     IF NOT FOUND THEN RAISE EXCEPTION 'Warehouse provisioning marker failed'; END IF;
   END IF;
   PERFORM set_config(key,b::text,true);
   IF NOT core.role_enabled(b,product) OR core.role_enabled(a,product) THEN RAISE EXCEPTION 'Scope switch failed'; END IF;
   PERFORM set_config(key,c::text,true);
   IF core.role_enabled(c,product) THEN RAISE EXCEPTION 'Disabled marker allowed'; END IF;
   RESET SESSION AUTHORIZATION;
   RESET ROLE;
 END LOOP;
 FOREACH denied IN ARRAY ARRAY['kitstak_auth','crm_app','pm_app','kitstak_release_ro','anon','authenticated'] LOOP
   EXECUTE format('SET LOCAL ROLE %I',denied);
   BEGIN
     PERFORM core.role_enabled(a,'core');
     RAISE EXCEPTION 'Unexpected execution';
   EXCEPTION WHEN insufficient_privilege THEN NULL;
   END;
   RESET ROLE;
 END LOOP;
END $test$;
ROLLBACK;
