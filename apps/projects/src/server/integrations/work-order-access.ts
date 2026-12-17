import 'server-only';
import { ORDER_HANDOFFS } from '@kitstak/capabilities/registry';
import { orgSiblingLevel } from '@/server/entitlements';
import { wmsTableExists, wmsTenantSchemaFor } from './detect';

/** The inventory card has its own switch. A work request needs both write
 * switches and this workspace's warehouse. WMS rechecks before execution. */
export async function workOrderRequestsEnabled(orgId: string) {
  try {
    const { app, source, target } = ORDER_HANDOFFS.build;
    const [projects, warehouse] = await Promise.all([
      orgSiblingLevel(orgId, app, 'write', source),
      orgSiblingLevel(orgId, 'wms', 'write', target),
    ]);
    if (projects !== 'full' || warehouse !== 'full') return false;
    const schema = await wmsTenantSchemaFor(orgId);
    return !!schema && (await wmsTableExists(schema, 'work_orders'));
  } catch {
    return false;
  }
}
