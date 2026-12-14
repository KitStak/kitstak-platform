-- Run separately from automatic migrations, as the schema owner.
-- Staging creates no login, membership grant, DML grant or runtime role switch.
-- A later rollout must explicitly allow-list tables for each service login.
DO $stage$
DECLARE
 app text;
 guard text;
 target record;
 predicate text;
 marker_name text;
 marker constant text := 'KitStak tenant guard staging v1';
BEGIN
 FOREACH app IN ARRAY ARRAY['pm','crm'] LOOP
   guard := app || '_app';
   IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname=guard) THEN
     EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT',guard);
     EXECUTE format('COMMENT ON ROLE %I IS %L',guard,marker);
   ELSIF NOT EXISTS (
      SELECT FROM pg_roles r WHERE rolname=guard AND NOT rolcanlogin AND NOT rolsuper
        AND NOT rolbypassrls AND NOT rolcreaterole AND NOT rolcreatedb AND NOT rolinherit
        AND shobj_description(r.oid,'pg_authid')=marker
   ) THEN
      RAISE EXCEPTION 'Unexpected existing guard role %', guard;
   END IF;
   predicate := format('org_id=nullif(current_setting(%L,true),'''')::uuid',app||'.org_id');
   FOR target IN
      SELECT c.oid, c.relname, c.relrowsecurity, a.atttypid
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      JOIN pg_attribute a ON a.attrelid=c.oid AND a.attname='org_id' AND NOT a.attisdropped
      WHERE n.nspname=app AND c.relkind IN ('r','p') ORDER BY c.relname
   LOOP
      IF NOT target.relrowsecurity OR target.atttypid <> 'uuid'::regtype THEN
         RAISE EXCEPTION 'Unsafe scope on %.%',app,target.relname;
      END IF;
      -- A permissive policy alone could be widened later by a public policy.
      FOREACH marker_name IN ARRAY ARRAY['workspace_allow','workspace_limit'] LOOP
        IF EXISTS (SELECT FROM pg_policy WHERE polrelid=target.oid AND polname=marker_name) THEN
          IF NOT EXISTS (SELECT FROM pg_policy WHERE polrelid=target.oid AND polname=marker_name AND polroles=ARRAY[guard::regrole::oid]) THEN
             RAISE EXCEPTION 'Policy name collision on %.%',app,target.relname;
          END IF;
          EXECUTE format('DROP POLICY %I ON %I.%I',marker_name,app,target.relname);
        END IF;
        EXECUTE format('CREATE POLICY %I ON %I.%I AS %s FOR ALL TO %I USING (%s) WITH CHECK (%s)',
          marker_name,app,target.relname,case when marker_name='workspace_allow' then 'PERMISSIVE' else 'RESTRICTIVE' end,guard,predicate,predicate);
      END LOOP;
   END LOOP;
 END LOOP;
END
$stage$;
