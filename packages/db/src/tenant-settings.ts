import { sql, type SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

/** Transaction-local only, including reads through sibling bridges. */
export function tenantSettings(orgId: string): SQL {
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(orgId))
    throw new Error('Invalid organization scope');
  return sql`select set_config('core.org_id',${orgId},true), set_config('pm.org_id',${orgId},true),
 set_config('crm.org_id',${orgId},true), set_config('pulse.org_id',${orgId},true),
 set_config('crew.org_id',${orgId},true), set_config('ledger.org_id',${orgId},true)`;
}

/**
 * Resolve service-specific scheduler targets under the bootstrap role. The database
 * returns identifiers only. A legacy owner runs one pass until its separate cutover.
 */
export async function scheduledScopes(db: Pick<NodePgDatabase, 'execute'>): Promise<(string | undefined)[]> {
  if (!/^postgres(?:ql)?:\/\/kitstak_/.test(process.env.DATABASE_URL ?? '')) return [undefined];
  const result = await db.execute<{ org_id: string }>(sql`select org_id from core.scheduled_workspaces()`);
  return result.rows.map((row) => row.org_id);
}
