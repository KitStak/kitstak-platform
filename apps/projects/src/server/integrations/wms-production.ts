/**
 * WMS reads for the Production tab: finished goods (kit stock on hand, free to ship, open order
 * demand), the lots of a finished kit and its stock movements. Read only from the org's own WMS
 * tenant schema, like `wms-kits.ts`. Fails soft: a read that cannot answer returns null.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { freeStockSql, wmsTable, type FreeStockSqlRow } from '@kitstak/db/wms-tenants';
import { db } from '@/server/db';
import type { DomainContext } from '@/server/domain/_shared';
import { wmsSchemaFor, wmsTableExists } from './detect';
import { resolveKitProduct, type KitProduct } from './wms-kits';

const rows = async <T>(statement: ReturnType<typeof sql>): Promise<T[]> =>
  ((await db.execute(statement)) as unknown as { rows: T[] }).rows;

/** Stock movement types shown as transfers of a finished kit. Fixed list, never user input. */
const TRANSFER_TYPES = ['Inventory Movement', 'Replenishment', 'Kitting'] as const;
const MAX_LOTS = 50;
const MAX_TRANSFERS = 25;

async function schema(ctx: DomainContext): Promise<string | null> {
  try {
    return await wmsSchemaFor(ctx, 'read');
  } catch {
    return null;
  }
}

export interface FinishedGoods {
  /** Kit units on hand (WMS kit stock). */
  readonly onHand: number;
  /** On hand, usable and not allocated to an order. */
  readonly available: number;
  /** Kit units still owed to open shipment orders. */
  readonly demand: number;
  /** Variants with a linked WMS kit that answered. */
  readonly linked: number;
  /** Variants that have no linked kit or whose kit was not found. */
  readonly missing: number;
}

interface VariantLink {
  readonly coreItemId: string | null;
  readonly wmsProductId: string | null;
}

/** Finished goods for the program's variants. Null when the org has no WMS to read. */
export async function finishedGoods(
  ctx: DomainContext,
  variants: readonly VariantLink[],
): Promise<FinishedGoods | null> {
  const name = await schema(ctx);
  if (!name || !(await wmsTableExists(name, 'products'))) return null;
  const products: KitProduct[] = [];
  let missing = 0;
  for (const variant of variants) {
    const product = await resolveKitProduct(ctx, variant).catch(() => null);
    if (!product || 'available' in product) missing++;
    else if (!products.some((p) => p.id === product.id)) products.push(product);
  }
  if (products.length === 0) return { onHand: 0, available: 0, demand: 0, linked: 0, missing };
  const ids = sql.join(
    products.map((p) => sql`${p.id}`),
    sql`, `,
  );
  let onHand = 0;
  let demand = 0;
  try {
    if (await wmsTableExists(name, 'kit_inventory_stats')) {
      const [stats] = await rows<{ current: number | null; pending: number | null }>(
        sql`select sum(s.current_inventory_qty)::float8 as current, sum(s.pending_order_qty)::float8 as pending
              from ${wmsTable(name, 'kit_inventory_stats')} s where s.kit_product_id in (${ids})`,
      );
      onHand = Number(stats?.current ?? 0);
      demand = Number(stats?.pending ?? 0);
    }
  } catch {
    return null;
  }
  let available = 0;
  try {
    const free = await rows<FreeStockSqlRow>(
      freeStockSql(
        name,
        products.map((p) => p.id),
      ),
    );
    for (const row of free) {
      if (row.locked || row.prevent || Number(row.countLocked) > 0) continue;
      available += Number(row.free);
    }
  } catch {
    available = 0;
  }
  return { onHand, available, demand, linked: products.length, missing };
}

export interface KitLot {
  readonly lot: string | null;
  readonly onHand: number;
  readonly allocated: number;
  readonly expiry: string | null;
  readonly locations: number;
}

/** Lots of a finished kit in stock, newest first. Null when there is no WMS or kit to read. */
export async function kitLots(ctx: DomainContext, variant: VariantLink): Promise<readonly KitLot[] | null> {
  const product = await resolveKitProduct(ctx, variant).catch(() => null);
  if (!product || 'available' in product) return null;
  const name = await schema(ctx);
  if (!name || !(await wmsTableExists(name, 'inventory'))) return null;
  try {
    const list = await rows<{
      lot: string | null;
      on_hand: number;
      allocated: number;
      expiry: string | null;
      locations: number;
    }>(
      sql`select i.lot_number as lot, sum(i.on_hand)::float8 as on_hand, sum(i.allocated)::float8 as allocated,
                 min(i.expiry_date) as expiry, count(distinct i.location_id)::int as locations
            from ${wmsTable(name, 'inventory')} i
           where i.product_id = ${product.id} and i.on_hand > 0
           group by i.lot_number order by max(i.received_at) desc limit ${MAX_LOTS}`,
    );
    return list.map((row) => ({
      lot: row.lot,
      onHand: Number(row.on_hand),
      allocated: Number(row.allocated),
      expiry: row.expiry,
      locations: row.locations,
    }));
  } catch {
    return null;
  }
}

export interface KitTransfer {
  readonly id: string;
  readonly at: string;
  readonly type: string;
  readonly qty: number;
  readonly lot: string | null;
  readonly from: string | null;
  readonly to: string | null;
}

/**
 * Recent movements of a finished kit, and every movement done for the linked WMS work orders.
 * Null when there is no WMS to read.
 */
export async function kitTransfers(
  ctx: DomainContext,
  input: { readonly variant: VariantLink | null; readonly wmsWorkOrderIds: readonly string[] },
): Promise<readonly KitTransfer[] | null> {
  const name = await schema(ctx);
  if (!name || !(await wmsTableExists(name, 'inventory_transactions'))) return null;
  const product = input.variant ? await resolveKitProduct(ctx, input.variant).catch(() => null) : null;
  const productId = product && !('available' in product) ? product.id : null;
  if (!productId && input.wmsWorkOrderIds.length === 0) return [];
  const types = sql.join(
    TRANSFER_TYPES.map((type) => sql`${type}`),
    sql`, `,
  );
  const byOrder = input.wmsWorkOrderIds.length
    ? sql`t.work_order_id in (${sql.join(
        input.wmsWorkOrderIds.map((id) => sql`${id}`),
        sql`, `,
      )})`
    : sql`false`;
  const byProduct = productId ? sql`(t.product_id = ${productId} and t.type in (${types}))` : sql`false`;
  const hasLocations = await wmsTableExists(name, 'locations');
  try {
    const list = await rows<{
      id: string;
      at: string;
      type: string;
      qty: number;
      lot: string | null;
      from_code: string | null;
      to_code: string | null;
    }>(
      hasLocations
        ? sql`select t.id, t.at, t.type, t.uom_qty::float8 as qty, coalesce(t.to_lot, t.from_lot) as lot,
                     f.code as from_code, d.code as to_code
                from ${wmsTable(name, 'inventory_transactions')} t
                left join ${wmsTable(name, 'locations')} f on f.id = t.from_location_id
                left join ${wmsTable(name, 'locations')} d on d.id = t.to_location_id
               where ${byOrder} or ${byProduct} order by t.at desc limit ${MAX_TRANSFERS}`
        : sql`select t.id, t.at, t.type, t.uom_qty::float8 as qty, coalesce(t.to_lot, t.from_lot) as lot,
                     null as from_code, null as to_code
                from ${wmsTable(name, 'inventory_transactions')} t
               where ${byOrder} or ${byProduct} order by t.at desc limit ${MAX_TRANSFERS}`,
    );
    return list.map((row) => ({
      id: row.id,
      at: row.at,
      type: row.type,
      qty: Number(row.qty),
      lot: row.lot,
      from: row.from_code,
      to: row.to_code,
    }));
  } catch {
    return null;
  }
}
