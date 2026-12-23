/**
 * Who may export everything (T-26): a warehouse admin who sees all of the org's data.
 *
 * The route asks for `settings.company_settings.update` first. That alone is not enough here:
 * the archive is not filtered by warehouse or client and is not masked by role restrictions, so
 * the person must also hold the admin role, reach every warehouse and every client, and have no
 * data restriction (carrier cost, carrier account data, rate shopping data).
 */
import { isWmsAdminRole } from '@kitstak/db/wms-access';
import type { AppDb } from '@/server/api/db';
import type { AuthContext } from '@/server/auth/context';
import { warehouses } from '@/server/db/schema';

export const EXPORT_EVERYTHING_PERMISSION = 'settings.company_settings.update';

export async function mayExportEverything(db: AppDb, auth: AuthContext): Promise<boolean> {
  if (!isWmsAdminRole(auth.user.role)) return false;
  if (auth.restrictions.length > 0) return false;
  if (auth.scope.clientIds !== 'all') return false;
  const reach = new Set(auth.scope.warehouseIds);
  const all = await db.select({ id: warehouses.id }).from(warehouses);
  return all.every((w) => reach.has(w.id));
}
