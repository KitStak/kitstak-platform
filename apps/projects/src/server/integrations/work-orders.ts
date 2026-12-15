import 'server-only';
import { ORDER_HANDOFFS } from '@kitstak/capabilities/registry';
import { orgSiblingLevel } from '@/server/entitlements';
import { wmsTenantSchemaFor } from './detect';

/** Inventory visibility does not authorize a work order. Check both switches. */
export async function workOrdersAvailable(orgId: string): Promise<boolean> {
  const { app, source, target } = ORDER_HANDOFFS.build;
  try {
    const [projects, warehouse] = await Promise.all([
      orgSiblingLevel(orgId, app, 'write', source),
      orgSiblingLevel(orgId, 'wms', 'write', target),
    ]);
    return projects === 'full' && warehouse === 'full' && !!(await wmsTenantSchemaFor(orgId));
  } catch {
    return false;
  }
}
