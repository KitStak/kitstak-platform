/** Standalone worker. Never import this entry point from the WMS service. */
import { readFileSync } from 'node:fs';
import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { z } from 'zod';
import { offlineEntitlements } from '@kitstak/entitlements/dev';
import { usesCoreRoles } from '@kitstak/db/member-roles';
import { buildTenantDb } from '@/server/db/tenant';
import * as schema from '@/server/db/schema';
import type { AppDb } from '@/server/api/db';
import { cancel, runOne, type Atomic } from './warehouse-worker';

async function main() {
  const [action, id, ...rest] = process.argv.slice(2);
  if (rest.length || !((action === 'once' && !id) || (action === 'cancel' && z.uuid().safeParse(id).success)))
    throw Error('Invalid worker command');
  if (
    process.env.DATABASE_URL ||
    process.env.POSTGRES_URL ||
    process.env.VERCEL ||
    offlineEntitlements() ||
    !usesCoreRoles('core') ||
    !usesCoreRoles('wms')
  )
    throw Error('Worker configuration required');
  const url = new URL(process.env.WMS_WORKER_URL ?? '');
  const ca = readFileSync(process.env.WMS_WORKER_CA_FILE ?? '', 'utf8');
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !url.username ||
    !url.password ||
    url.search ||
    url.hash ||
    !url.hostname ||
    url.hostname !== process.env.WMS_WORKER_HOST ||
    url.pathname !== '/' + process.env.WMS_WORKER_DATABASE ||
    !ca.includes('BEGIN CERTIFICATE')
  )
    throw Error('Invalid worker destination');
  const client = postgres(url.toString(), {
    max: 1,
    prepare: false,
    ssl: { ca, rejectUnauthorized: true, servername: url.hostname },
    connect_timeout: 10,
    onnotice: () => {},
    connection: {
      application_name: 'warehouse-provisioner',
      statement_timeout: 90000,
      idle_in_transaction_session_timeout: 60000,
    },
  });
  try {
    const [identity] =
      await client`SELECT current_user=session_user AND current_user=${process.env.WMS_WORKER_OWNER ?? ''}
 AND current_database()=${process.env.WMS_WORKER_DATABASE ?? ''} AND current_user !~ '^kitstak_'
 AND current_user='warehouse_provisioner'
 AND NOT (SELECT rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication FROM pg_roles WHERE rolname=current_user)
 AND NOT (NOT EXISTS(SELECT FROM pg_roles WHERE rolname='warehouse_custodian'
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
     AND has_any_column_privilege('warehouse_provisioner',t.oid,'SELECT')))
 AND has_database_privilege(current_database(),'CREATE')
 AND has_schema_privilege('wms','USAGE')
 AND NOT has_schema_privilege('core','CREATE')
 AND NOT has_schema_privilege('wms_setup','CREATE')
 AND NOT has_function_privilege('core.role_enabled(uuid,text)','EXECUTE')
 AND has_function_privilege('wms_setup.provision(uuid,integer,text)','EXECUTE')
 AND EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
   WHERE p.oid='wms_setup.provision(uuid,integer,text)'::regprocedure AND p.prosecdef AND p.proconfig=ARRAY['search_path=pg_catalog']
     AND p.proowner=n.nspowner AND p.proowner=(SELECT proowner FROM pg_proc WHERE oid='core.role_enabled(uuid,text)'::regprocedure))
 AND NOT EXISTS(SELECT FROM pg_class c WHERE c.relnamespace='core'::regnamespace AND c.relkind IN ('r','p','v')
   AND (has_any_column_privilege(c.oid,'SELECT,INSERT,UPDATE') OR has_table_privilege(c.oid,'DELETE,TRUNCATE,TRIGGER')))
 AND NOT has_database_privilege('kitstak_wms',current_database(),'CREATE')
 AND NOT has_database_privilege('kitstak_auth',current_database(),'CREATE') AS ok`;
    if (!identity?.ok) throw Error('Dedicated warehouse provisioner required');
    const db = drizzle(client, { schema }) as unknown as AppDb;
    const atomic: Atomic = async (work) =>
      client.begin(async (tx) => {
        // Both Drizzle handles borrow this one transaction. No inner commit or additional connection.
        const borrowed = {
          options: client.options,
          unsafe: tx.unsafe.bind(tx),
          begin: <T>(fn: (session: typeof tx) => Promise<T>) => fn(tx),
        };
        const owner = drizzle(borrowed as never, { schema }) as unknown as AppDb;
        return work(owner, (name) => buildTenantDb({ kind: 'postgres', client: borrowed }, name));
      });
    const status =
      action === 'cancel' ? ((await cancel(db, id!)) ? 'cancelled' : 'unchanged') : await runOne(db, atomic);
    console.info('warehouse-worker', status);
    if (['exhausted', 'failed', 'superseded'].includes(status)) process.exitCode = 2;
  } finally {
    await client.end({ timeout: 5 });
  }
}
main().catch(() => {
  console.error('Warehouse worker stopped. Verify operator configuration and queue audit.');
  process.exitCode = 1;
});
