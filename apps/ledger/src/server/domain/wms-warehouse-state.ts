/**
 * Why a purchase order line could not be checked when a bill is saved (F-128). The warehouse reader
 * (`poLineFacts` in wms-purchase-orders.ts) fails soft: it reads null both when the workspace has no
 * warehouse and when the read failed. A save that needs the answer asks here, and gets:
 *   - `none`: no warehouse, or no purchase orders in it;
 *   - `locked`: the warehouse is there but KitStak WMS is locked for the workspace;
 *   - `unreadable`: the warehouse is there and open, or a read here failed (the entitlement read
 *     included), so the person should try again.
 *
 * Same lookups as `wmsPurchaseSchema`, but an error reads as `unreadable` instead of "no WMS". The
 * warehouse schemas and `core.wms_tenants` have no Ledger policy, so the reads run `asSystem` for
 * this workspace's own org id only.
 */
import { integration } from '@kitstak/capabilities/registry';
import 'server-only';
import { sql } from 'drizzle-orm';
import { findWmsTenantSchema, isWmsSchemaName } from '@kitstak/db/wms-tenants';
import { db } from '@/server/db';
import { asSystem, scoped } from '@/server/db/scope';
import { orgSiblingLevelOrThrow } from '@/server/entitlements';
import type { DomainContext } from './_shared';

export type WmsWarehouseState = 'none' | 'locked' | 'unreadable';

export const wmsWarehouseState = scoped(async function wmsWarehouseState(
  ctx: DomainContext,
): Promise<WmsWarehouseState> {
  try {
    // The same access as the reader (`read`: full or view only, as in `poLineFacts`). A failed read
    // throws here instead of reading as locked.
    const level = await orgSiblingLevelOrThrow(
      ctx.orgId,
      ...integration('ledger.wms.purchase_orders', 'read'),
    );
    return await asSystem(
      'sibling read: whether this workspace own warehouse has purchase orders, for a bill line that points at one (WMS schemas have no Ledger policy)',
      async (): Promise<WmsWarehouseState> => {
        const registry = await db.execute<{ ok: boolean }>(
          sql`select to_regclass('core.wms_tenants') is not null as ok`,
        );
        if (!registry.rows[0]?.ok) return 'none';
        const schema = await findWmsTenantSchema(db, ctx.orgId);
        if (!schema || !isWmsSchemaName(schema)) return 'none';
        const tables = await db.execute<{ ok: boolean }>(
          sql`select (to_regclass(${`"${schema}"."purchase_order_lines"`}) is not null and to_regclass(${`"${schema}"."purchase_orders"`}) is not null and to_regclass(${`"${schema}"."receipts"`}) is not null) as ok`,
        );
        if (!tables.rows[0]?.ok) return 'none';
        return level === 'off' ? 'locked' : 'unreadable';
      },
    );
  } catch (error) {
    console.error('[ledger] WMS warehouse check failed', error instanceof Error ? error.message : error);
    return 'unreadable';
  }
});
