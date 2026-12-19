// Run from apps/wms. Uses only a pinned, locally present disposable image.
// Synthetic SQL fixture, no application environment, network, host mounts or persisted data.
const { spawnSync } = require('node:child_process'),
  read = (p) => require('node:fs').readFileSync(p, 'utf8').replaceAll('\r', '');
const dir = '../../packages/db/drizzle/';
const guard = read(dir + '0050_role_guard.sql')
  .split('--> statement-breakpoint')
  .find((x) => x.includes('CREATE OR REPLACE FUNCTION core.role_enabled'));
const migration = read(dir + '0063_role_enabled_privileges.sql');
const queue = read('scripts/warehouse-queue.sql');
const identity = read('scripts/run-warehouse-worker.ts')
  .split('await client`')[1]
  .split('`')[0]
  .replace(/\$\{process.env.WMS_WORKER_OWNER[^}]*\}/, "'warehouse_provisioner'")
  .replace(/\$\{process.env.WMS_WORKER_DATABASE[^}]*\}/, "'postgres'");
const stop = read('scripts/warehouse-stop-intake.sql');
const suspend = stop + '\n' + read('scripts/warehouse-suspend.sql');
const resume = read('scripts/warehouse-resume.sql');
const deny = `
DO $$ BEGIN
 IF has_schema_privilege('kitstak_auth','wms_setup','USAGE') OR
   has_schema_privilege('warehouse_provisioner','wms_setup','USAGE') OR
   has_function_privilege('warehouse_provisioner','wms_setup.provision(uuid,integer,text)','EXECUTE')
 THEN RAISE EXCEPTION 'suspended access reopened'; END IF;
END $$;
`;
const resumeBody = resume.split('DO $resume$')[1]?.split('$resume$;')[0];
if (!resumeBody) throw Error('Cannot locate reviewed resume guard');
const drift = [
  'GRANT UPDATE(actor) ON wms_setup.jobs TO warehouse_provisioner',
  'GRANT UPDATE(state) ON wms_setup.jobs TO warehouse_provisioner WITH GRANT OPTION',
  'REVOKE UPDATE(warehouse) ON wms_setup.jobs FROM warehouse_provisioner',
  'GRANT SELECT(actor) ON wms_setup.jobs TO kitstak_auth',
  'GRANT INSERT ON wms_setup.events TO warehouse_provisioner',
  'ALTER TABLE wms_setup.jobs DISABLE ROW LEVEL SECURITY',
]
  .map(
    (change, index) => `
BEGIN;
SET LOCAL search_path=pg_catalog;
${change};
DO $test$
BEGIN
 BEGIN
   ${resumeBody};
   RAISE EXCEPTION 'accepted drift';
 EXCEPTION WHEN raise_exception THEN
   IF SQLERRM<>'${index < 4 ? 'Expected original suspended and drained queue' : 'Queue definition changed'}' THEN RAISE; END IF;
 END;
END
$test$;
${deny}
ROLLBACK;
`,
  )
  .join('\n');
const sql = `
CREATE ROLE core_installer LOGIN;
GRANT CREATE ON DATABASE postgres TO core_installer;
SET SESSION AUTHORIZATION core_installer;
CREATE SCHEMA core;
CREATE SCHEMA wms;
CREATE TABLE core.role_cutover(org_id uuid,app text);
${guard}
${migration}
RESET SESSION AUTHORIZATION;
CREATE ROLE kitstak_wms LOGIN;
CREATE ROLE kitstak_auth NOLOGIN;
CREATE ROLE warehouse_provisioner LOGIN;
CREATE ROLE warehouse_custodian NOLOGIN;
GRANT warehouse_provisioner TO core_installer WITH INHERIT TRUE, SET FALSE;
GRANT warehouse_custodian TO core_installer WITH INHERIT TRUE, SET TRUE;
GRANT CREATE ON DATABASE postgres TO warehouse_custodian;
GRANT CREATE ON DATABASE postgres TO warehouse_provisioner;
GRANT kitstak_auth TO kitstak_wms WITH INHERIT FALSE, SET TRUE;
SET SESSION AUTHORIZATION core_installer;
CREATE TABLE wms.__tenant_migrations(name text);
ALTER TABLE wms.__tenant_migrations ENABLE ROW LEVEL SECURITY;
CREATE POLICY worker_ledger ON wms.__tenant_migrations FOR SELECT TO warehouse_provisioner USING (true);
GRANT SELECT ON wms.__tenant_migrations TO warehouse_provisioner;
GRANT USAGE ON SCHEMA core TO warehouse_provisioner,kitstak_auth;
GRANT USAGE ON SCHEMA wms TO warehouse_provisioner;
CREATE TABLE core.member(organization_id uuid,user_id uuid,role text);
GRANT SELECT ON core.member TO kitstak_auth;
CREATE TABLE core."user"(id uuid,name text,email text);
CREATE TABLE core.organization(id uuid,name text);
CREATE TABLE core.member_roles(org_id uuid,user_id uuid,app text,template text,scopes jsonb,granted_by uuid,role_id uuid);
CREATE TABLE core.wms_tenants(org_id uuid PRIMARY KEY,schema_name text,status text,provisioned_at timestamptz,provisioned_by uuid);
CREATE TABLE core.entitlements(org_id uuid,module text,status text,current_period_end timestamptz);
CREATE TABLE core.invitation(id uuid);
CREATE TABLE core.billing_subscriptions(org_id uuid,items jsonb,status text,warehouses integer);
INSERT INTO core.organization VALUES(gen_random_uuid(),'Org');
INSERT INTO core."user" VALUES(gen_random_uuid(),'Owner','test@example.invalid');
INSERT INTO core.member SELECT o.id,u.id,'owner' FROM core.organization o,core."user" u;
INSERT INTO core.member_roles SELECT organization_id,user_id,'core','core.owner','{}',NULL,NULL FROM core.member;
INSERT INTO core.role_cutover SELECT organization_id,app FROM core.member, unnest(ARRAY['core','wms']) app;
INSERT INTO core.entitlements SELECT organization_id,'wms','active',NULL FROM core.member;
SET SESSION AUTHORIZATION core_installer;
${queue}
SELECT organization_id AS org,user_id AS actor,'wms_'||replace(organization_id::text,'-','') AS ns FROM core.member \\gset
SET SESSION AUTHORIZATION kitstak_wms;
BEGIN;
SET LOCAL ROLE kitstak_auth;
SELECT set_config('core.actor_id',:'actor',true) AS ignored \\gset
INSERT INTO wms_setup.jobs(org_id,warehouse) VALUES(:'org','{}') RETURNING id AS job \\gset
COMMIT;
SET SESSION AUTHORIZATION core_installer;
${stop}
DO $$ BEGIN
 IF has_schema_privilege('kitstak_auth','wms_setup','USAGE') OR has_any_column_privilege('kitstak_auth','wms_setup.jobs','INSERT')
 OR NOT EXISTS(SELECT FROM wms_setup.jobs WHERE state='queued') THEN RAISE EXCEPTION 'intake still enabled'; END IF;
END $$;
BEGIN;
CREATE POLICY fixture_leak ON wms.__tenant_migrations FOR SELECT TO PUBLIC USING(true);
SET LOCAL SESSION AUTHORIZATION warehouse_provisioner;
DO $$ BEGIN IF (SELECT ok FROM (${identity}) checked) THEN RAISE EXCEPTION 'unsafe template accepted'; END IF; END $$;
ROLLBACK;
SET SESSION AUTHORIZATION warehouse_provisioner;
DO $$ BEGIN IF NOT (SELECT ok FROM (${identity}) checked) THEN RAISE EXCEPTION 'worker readiness failed'; END IF; END $$;
UPDATE wms_setup.jobs SET state='running',generation=1 WHERE id=:'job';
BEGIN;
SELECT org AS result FROM wms_setup.provision(:'job',1,'check') \\gset
CREATE SCHEMA :"ns";
CREATE TABLE :"ns".warehouses(id serial);
CREATE VIEW :"ns".report AS SELECT id FROM :"ns".warehouses;
CREATE FUNCTION :"ns".demo() RETURNS int LANGUAGE sql AS 'SELECT 1';
ALTER TABLE :"ns".warehouses ENABLE ROW LEVEL SECURITY;
SELECT org AS result FROM wms_setup.provision(:'job',1,'register') \\gset
SELECT org AS result FROM wms_setup.provision(:'job',1,'activate') \\gset
UPDATE wms_setup.jobs SET state='done',warehouse_code='QA',warehouse=NULL WHERE id=:'job' RETURNING id AS receipt \\gset
DO $$ BEGIN
 IF has_any_column_privilege(current_user,'wms_setup.events','INSERT') THEN RAISE EXCEPTION 'untrusted event writes'; END IF;
END $$;
COMMIT;
DO $$ DECLARE target text; BEGIN
 SELECT nspname INTO STRICT target FROM pg_namespace WHERE nspname ~ '^wms_[0-9a-f]{32}$';
 IF has_schema_privilege(current_user,target,'USAGE,CREATE') OR pg_has_role(current_user,'warehouse_custodian','SET')
 THEN RAISE EXCEPTION 'worker still has access'; END IF;
 BEGIN
   EXECUTE format('SELECT * FROM %I.warehouses',target);
   RAISE EXCEPTION 'worker retained read access';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN
   EXECUTE format('DROP SCHEMA %I CASCADE',target);
   RAISE EXCEPTION 'worker retained ownership';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SET SESSION AUTHORIZATION core_installer;
SET ROLE warehouse_custodian;
ALTER TABLE :"ns".warehouses ADD COLUMN migration_probe integer;
RESET ROLE;
DO $$ BEGIN
 IF NOT EXISTS(SELECT FROM core.wms_tenants WHERE status='active') OR EXISTS(SELECT FROM wms_setup.inflight)
 OR has_function_privilege('kitstak_auth','wms_setup.provision(uuid,integer,text)','EXECUTE')
 OR has_table_privilege('warehouse_provisioner','core.member_roles','INSERT,UPDATE,SELECT,DELETE')
 THEN RAISE EXCEPTION 'worker proof failed'; END IF;
END $$;
${suspend}
${deny}
${drift}
${resume}
DO $$ BEGIN
 IF NOT has_schema_privilege('kitstak_auth','wms_setup','USAGE')
  OR NOT has_column_privilege('kitstak_auth','wms_setup.jobs','warehouse','INSERT')
  OR has_column_privilege('kitstak_auth','wms_setup.jobs','warehouse','SELECT')
  OR has_column_privilege('warehouse_provisioner','wms_setup.jobs','actor','UPDATE')
  OR NOT has_function_privilege('warehouse_provisioner','wms_setup.provision(uuid,integer,text)','EXECUTE')
  OR NOT EXISTS(SELECT FROM wms_setup.jobs WHERE state='done' AND warehouse IS NULL)
 THEN RAISE EXCEPTION 'invalid resumed permissions or lost history'; END IF;
END $$;
${suspend}
${deny}
`;
const args = [
  '--host',
  process.platform === 'win32' ? 'npipe:////./pipe/dockerDesktopLinuxEngine' : 'unix:///var/run/docker.sock',
  'run',
  '--pull=never',
  '--rm',
  '-i',
  '--network=none',
  '--read-only',
  '--user=999:999',
  '--cap-drop=ALL',
  '--security-opt=no-new-privileges:true',
  '--log-driver=none',
  '--tmpfs',
  '/tmp:rw,noexec,nosuid,nodev,size=512m,mode=1777',
  '--tmpfs',
  '/var/lib/postgresql/data:rw,noexec,nosuid,nodev,size=512m,mode=0700,uid=999,gid=999',
  '--entrypoint',
  'sh',
  'postgres@sha256:2c8b5bd9fc09bfde001dd6a6f7cd19294a20be098d555b64c945a1de8a233a49',
  '-ec',
  `initdb -D "$PGDATA" -E UTF8 --locale=C --auth-host=reject --auth-local=trust >/dev/null
pg_ctl -D "$PGDATA" -o "-c listen_addresses='' -c unix_socket_directories=/tmp" -l /tmp/fixture.log -w start
exec psql -h /tmp -U postgres -X -w -q -v ON_ERROR_STOP=1 -f -`,
];
const r = spawnSync('docker', args, { input: sql, encoding: 'utf8', timeout: 90000 });
if (r.status !== 0) {
  console.log(r.error?.message || r.stderr.slice(-860));
  process.exit(1);
}
console.log(
  'Isolated PostgreSQL queue, guarded activation, receipt, authority, suspension, six drift refusals and resume passed',
);
