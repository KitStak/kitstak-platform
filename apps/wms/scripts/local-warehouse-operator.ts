/** Local hand-off only. The caller supplies the verified server session, never a body actor. */
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { z } from 'zod';
import { clearEntitlementsCache } from '@kitstak/entitlements';
import { coreAccess, usesCoreRoles } from '@kitstak/db/member-roles';
import { isWmsSetupRole } from '@kitstak/db/wms-access';
import { firstWarehouseSchema } from '@/server/tenancy/starter-seed';
import type { ProvisionInput } from '@/server/tenancy/provision';
import { buildTenantDb } from '@/server/db/tenant';
import { drizzle } from 'drizzle-orm/pglite';
import * as schema from '@/server/db/schema';
import type { AppDb } from '@/server/api/db';
import { provisionAsOwner } from './provision-guarded';

const request = z.strictObject({ orgId: z.uuid(), warehouse: firstWarehouseSchema });

/**
 * The local runner accepts an in-memory PGlite fixture only. No network client,
 * credentials, live request route or administrative handle enters the submitter.
 * The trusted harness owns both capabilities. Only submit is passed to the caller.
 */
export function localOperator(pg: PGlite) {
  if (!(pg instanceof PGlite) || (pg.dataDir && pg.dataDir !== 'memory://'))
    throw new Error('In-memory warehouse fixture required');
  const pending = new Map<string, ProvisionInput>();

  async function submit(session: { user: { id: string } }, body: unknown) {
    const userId = z.uuid().parse(session.user.id);
    const { orgId, warehouse } = request.parse(body);
    await pg.transaction(async (tx) => {
      await tx.exec('SET LOCAL ROLE kitstak_auth;');
      await tx.query("SELECT set_config('core.actor_id',$1,true)", [userId]);
      const { rows } = await tx.query<{ role: string }>(
        `SELECT role FROM core.member
          WHERE current_user='kitstak_auth' AND NOT has_database_privilege(current_user,current_database(),'CREATE')
          AND pg_has_role('kitstak_wms','kitstak_auth','SET')
          AND NOT has_database_privilege('kitstak_wms',current_database(),'CREATE')
          AND NOT has_table_privilege('kitstak_wms','core.wms_tenants','INSERT,UPDATE,DELETE')
          AND organization_id=$1 AND user_id=$2`,
        [orgId, userId],
      );

      if (rows.length !== 1 || !isWmsSetupRole(rows[0].role)) throw new Error('Setup denied');
    });
    const ticket = randomUUID();
    pending.set(ticket, { userId, orgId, warehouse });
    return ticket;
  }

  async function processOne(ticket: string) {
    const input = pending.get(ticket);
    if (!input || !pending.delete(ticket)) throw new Error('Unknown or consumed request');
    const { orgId, userId } = input;
    const check = await pg.query<{ ok: boolean }>(
      "SELECT current_user=session_user AND current_user=pg_get_userbyid(nspowner) AS ok FROM pg_namespace WHERE nspname='wms'",
    );
    if (!check.rows[0]?.ok) throw new Error('Operator context unavailable');
    if (!usesCoreRoles('core') || !usesCoreRoles('wms')) throw new Error('Core roles required');
    const db = drizzle(pg, { schema }) as unknown as AppDb;
    const { rows } = await pg.query<{ role: string }>(
      `SELECT role FROM core.member WHERE organization_id=$1 AND user_id=$2
        AND core.role_enabled($1,'core') AND core.role_enabled($1,'wms')`,
      [orgId, userId],
    );
    if (rows.length !== 1 || !isWmsSetupRole(rows[0].role)) throw new Error('Setup no longer eligible');
    const access = await coreAccess(db, orgId, userId, rows[0].role.split(','));
    if (!access.hasTemplate('owner') && !access.hasTemplate('admin'))
      throw new Error('Core assignment required');
    clearEntitlementsCache(orgId);
    return provisionAsOwner(
      db,
      async (name) => {
        let blocked = false;
        try {
          await pg.transaction(async (tx) => {
            await tx.exec('SET LOCAL ROLE kitstak_wms');
            await tx.query('SELECT core.scope_warehouse($1)', [name]);
          });
        } catch (error) {
          if ((error as { code?: string }).code !== 'P0002') throw error;
          blocked = true;
        }
        if (!blocked) throw new Error('Pending warehouse was accessible');
        return buildTenantDb({ kind: 'pglite', client: pg }, name);
      },
      input,
    );
  }
  return { submit, processOne };
}
