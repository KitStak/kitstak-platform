import { sql, type SQL } from 'drizzle-orm';

/** Transaction-local only, including reads through sibling bridges. */
export function tenantSettings(orgId: string): SQL {
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(orgId))
    throw new Error('Invalid organization scope');
  return sql`select set_config('core.org_id',${orgId},true), set_config('pm.org_id',${orgId},true),
 set_config('crm.org_id',${orgId},true), set_config('pulse.org_id',${orgId},true),
 set_config('crew.org_id',${orgId},true), set_config('ledger.org_id',${orgId},true)`;
}
