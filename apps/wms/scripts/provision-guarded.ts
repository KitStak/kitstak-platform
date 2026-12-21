import { createHash } from 'node:crypto';
import { clearEntitlementsCache } from '@kitstak/entitlements';
import { coreAccess, usesCoreRoles } from '@kitstak/db/member-roles';
import { isWmsSetupRole } from '@kitstak/db/wms-access';
import { wmsModuleEntitledForOrg } from '@/server/auth/entitlements';
import { assertWarehouseAvailable } from '@/server/auth/plan';
/** Provisioning process only. No web login, ambient pool or credential fallback. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { sql } from 'drizzle-orm';
import { assertWmsSchemaName } from '@kitstak/db/wms-tenants';
import type { AppDb } from '@/server/api/db';
import { dbGet, dbRun } from '@/server/db/sql';
import { provisionWarehouse, type ProvisionInput } from '@/server/tenancy/provision';

export function reviewedWarehouseBlock(source: string, schema: string) {
  if (!/^wms_[0-9a-f]{32}$/.test(schema)) throw new Error('Expected a dedicated tenant schema');
  const hash = createHash('sha256').update(source.replaceAll('\r\n', '\n')).digest('hex');
  if (hash !== '74636de1e5e47cd511003cda494f606d6e0419cd0bc109145350a6214e2224e9')
    throw new Error('Warehouse policy source changed');
  const block = source.match(/DO \$warehouses\$[\s\S]+?\$warehouses\$;/g);
  if (block?.length !== 1) throw new Error('Expected the reviewed warehouse installer');
  const loop = /FOR ns IN SELECT nspname FROM pg_namespace WHERE nspname ~ '[^']+' LOOP/g;
  if (block[0].match(loop)?.length !== 1) throw new Error('Unexpected warehouse loop');
  return block[0].replace(loop, "FOR ns IN SELECT '" + schema + "'::text LOOP");
}

export async function installWarehousePolicies(tx: AppDb, target: string) {
  const schema = assertWmsSchemaName(target);
  if (!/^wms_[0-9a-f]{32}$/.test(schema)) throw new Error('Expected a dedicated tenant schema');
  const source = readFileSync(resolve(process.cwd(), '../../deploy/tenant-guards/wms.sql'), 'utf8');
  await dbRun(tx, sql.raw(reviewedWarehouseBlock(source, schema)));
  const result = await dbGet<{ ready: boolean }>(
    tx,
    sql`WITH expected AS (
         SELECT relname FROM pg_class WHERE relnamespace='wms'::regnamespace AND relkind IN ('r','p')
       ), actual AS (
         SELECT c.* FROM pg_class c WHERE c.relnamespace=to_regnamespace(${schema}) AND c.relkind IN ('r','p')
       )
       SELECT has_function_privilege('kitstak_wms','core.scope_warehouse(text)','EXECUTE')
       AND has_schema_privilege('kitstak_wms',${schema},'USAGE')
       AND NOT has_schema_privilege('kitstak_wms',${schema},'CREATE')
       AND EXISTS (SELECT FROM actual WHERE relname='warehouses')
       AND NOT EXISTS (SELECT FROM expected FULL JOIN actual USING(relname)
                       WHERE expected.relname IS NULL OR actual.relname IS NULL)
       AND NOT EXISTS (
         SELECT FROM actual c WHERE NOT c.relrowsecurity OR c.relowner<>current_user::regrole
           OR EXISTS(SELECT FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) priv
             WHERE NOT has_table_privilege('kitstak_wms',c.oid,priv))
           OR has_table_privilege('kitstak_wms',c.oid,'TRUNCATE,TRIGGER,REFERENCES')
           OR 2<>(SELECT count(*) FROM pg_policy p WHERE p.polrelid=c.oid)
           OR 2<>(SELECT count(*) FROM pg_policy p WHERE p.polrelid=c.oid AND p.polcmd='*'
             AND p.polroles=ARRAY['kitstak_scoped'::regrole::oid]
             AND ((p.polname='warehouse_limit' AND NOT p.polpermissive)
               OR (p.polname='warehouse_allow' AND p.polpermissive))
             AND pg_get_expr(p.polqual,p.polrelid)=pg_get_expr(p.polwithcheck,p.polrelid)
             AND pg_get_expr(p.polqual,p.polrelid)=(
               SELECT replace(pg_get_expr(template.polqual,template.polrelid),'''wms''',quote_literal(${schema}::text))
               FROM pg_policy template
               WHERE template.polrelid='wms.warehouses'::regclass AND template.polname=p.polname)
             AND strpos(pg_get_expr(p.polqual,p.polrelid),quote_literal(${schema}::text))>0
             AND strpos(pg_get_expr(p.polqual,p.polrelid),'''active''')>0
             AND strpos(pg_get_expr(p.polqual,p.polrelid),'''core.org_id''')>0)
       ) AS ready`,
  );
  if (!result?.ready) throw new Error('Warehouse policies not installed');
}

/** Run in the same write transaction as the seed. A refusal rolls back the new admin too. */
export async function authorizeActivation(tx: AppDb, { orgId, userId }: ProvisionInput, afterSeed = true) {
  if (!usesCoreRoles('core') || !usesCoreRoles('wms')) throw new Error('Core roles required');
  const member = await dbGet<{ role: string }>(
    tx,
    sql`SELECT role FROM core.member
    WHERE organization_id=${orgId}::uuid AND user_id=${userId}::uuid FOR SHARE`,
  );
  if (!member || !isWmsSetupRole(member.role)) throw new Error('Membership changed during setup');
  const markers = await dbGet<{ ok: boolean }>(
    tx,
    sql`SELECT count(*)=2 AS ok FROM (
    SELECT app FROM core.role_cutover WHERE org_id=${orgId}::uuid AND app IN ('core','wms') FOR SHARE
  ) markers`,
  );
  if (!markers?.ok) throw new Error('Cutover changed during setup');
  await dbRun(
    tx,
    sql`SELECT id FROM core.member_roles WHERE org_id=${orgId}::uuid
      AND user_id=${userId}::uuid AND app IN ('core','wms') FOR SHARE`,
  );
  const access = await coreAccess(tx, orgId, userId, member.role.split(','));
  if (!access.hasTemplate('owner') && !access.hasTemplate('admin'))
    throw new Error('Core assignment changed during setup');
  const admin = await dbGet<{ ok: boolean }>(
    tx,
    sql`SELECT EXISTS (
    SELECT FROM core.member_roles WHERE org_id=${orgId}::uuid AND user_id=${userId}::uuid
      AND app='wms' AND template='wms.admin'
  ) AS ok`,
  );
  if (afterSeed && !admin?.ok) throw new Error('Missing warehouse administrator assignment');
  const entitlement = await dbGet<{ id: string }>(
    tx,
    sql`SELECT id FROM core.entitlements
    WHERE org_id=${orgId}::uuid AND module='wms' AND status IN ('active','trialing') FOR SHARE`,
  );
  clearEntitlementsCache(orgId);
  if (!entitlement || !(await wmsModuleEntitledForOrg(tx, orgId)))
    throw new Error('Entitlement changed during setup');
  await assertWarehouseAvailable(tx, orgId, 1);
}

export async function provisionAsOwner(
  owner: AppDb,
  ownerTenant: (name: string) => Promise<AppDb>,
  input: ProvisionInput,
  atomic = false,
) {
  const ready = await dbGet<{ guarded: boolean }>(
    owner,
    sql`SELECT to_regrole('kitstak_wms') IS NOT NULL AS guarded`,
  );
  if (!ready?.guarded) throw new Error('Install the reviewed runtime before provisioning');
  return provisionWarehouse(
    owner,
    { tenantDb: ownerTenant, installWarehousePolicies, authorizeActivation, atomic },
    input,
  );
}
