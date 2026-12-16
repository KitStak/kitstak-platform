/**
 * Available To Promise (BUILD_PLAN F5, spec 04/07):
 *   Current ATP    = Undamaged − Open SO
 *   Planned ATP    = Current ATP + Open PO
 *   On Hand        = undamaged stock in sync-allowed locations
 *   Sellable       = On Hand − Open SO
 *   Pickable       = unallocated, undamaged Stock in allocatable, unlocked locations
 *   Unallocated SO = Open SO − Allocated SO
 *
 * `atpComponentsSql()` is the SQL builder reused by M06 (ATP grid) and M13 (reports).
 */
import { sql, type SQL } from 'drizzle-orm';
import type { Tx } from './types';
import { dbAll } from '../db/sql';

/** SO statuses whose remaining quantity is demand. */
export const OPEN_SO_STATUSES = [
  'Open',
  'Shortage',
  'On Hold',
  'Ready to Pick',
  'Picking Started',
  'Ready to Sort',
  'Sorting Started',
  'Ready to Pack',
  'Packing Started',
  'Ready to Load',
  'Loading Started',
  'Ready to Ship',
  'Partially Shipped',
] as const;
export const OPEN_PO_STATUSES = ['Pending', 'Started', 'Receiving'] as const;

export interface AtpComponents {
  readonly productId: string;
  readonly warehouseId: string;
  readonly clientId: string;
  readonly total: number;
  readonly damaged: number;
  readonly allocatedSo: number;
  readonly openSo: number;
  readonly openPo: number;
  readonly onHand: number;
  readonly pickable: number;
}

export interface AtpRow extends AtpComponents {
  readonly undamaged: number;
  readonly currentAtp: number;
  readonly plannedAtp: number;
  readonly sellable: number;
  readonly unallocatedSo: number;
}

export function computeAtp(c: AtpComponents): AtpRow {
  const undamaged = c.total - c.damaged;
  const currentAtp = undamaged - c.openSo;
  return {
    ...c,
    undamaged,
    currentAtp,
    plannedAtp: currentAtp + c.openPo,
    sellable: c.onHand - c.openSo,
    unallocatedSo: Math.max(0, c.openSo - c.allocatedSo),
  };
}

const list = (values: readonly string[]): SQL =>
  sql.raw(values.map((v) => `'${v.replace(/'/g, "''")}'`).join(','));

export interface AtpFilter {
  readonly warehouseIds?: readonly string[];
  readonly clientIds?: readonly string[];
  readonly productIds?: readonly string[];
}

function inFilter(column: string, values: readonly string[] | undefined): SQL {
  if (!values) return sql``;
  if (values.length === 0) return sql` AND false`;
  return sql` AND ${sql.raw(column)} IN (${sql.join(
    values.map((v) => sql`${v}`),
    sql`, `,
  )})`;
}

/** `AND (col IN ids OR col is a component of a kit in ids)`: kit rows are built from their components. */
function withComponents(column: string, values: readonly string[] | undefined): SQL {
  if (!values) return sql``;
  if (values.length === 0) return sql` AND false`;
  const ids = sql.join(
    values.map((v) => sql`${v}`),
    sql`, `,
  );
  return sql` AND (${sql.raw(column)} IN (${ids}) OR ${sql.raw(column)} IN (SELECT kc.component_product_id FROM kit_components kc WHERE kc.kit_product_id IN (${ids})))`;
}

/**
 * One row per (product, warehouse) with the raw ATP components. Products with no stock,
 * no open SO and no open PO are omitted.
 *
 * Kit to Order kits (F-01) have no stock of their own: they are built per order from their
 * components, so their row is derived from the component rows and agrees with Kit Inventory.
 *   - Component demand includes kit lines not yet exploded (kit qty x component qty); exploded
 *     component lines are ordinary order lines and count as they are.
 *   - Kit Current / Planned ATP and Sellable = the whole kits the components' own Current / Planned
 *     ATP and Sellable cover; Pickable = whole kits from free allocatable components (Kit
 *     Inventory's Net Kitting Capacity). Open SO is the kit's own open demand, Allocated SO the whole
 *     kits its component lines hold. Total and On Hand are set so the usual formulas
 *     (Current ATP = Undamaged - Open SO, Sellable = On Hand - Open SO) give those numbers.
 */
export function atpComponentsSql(filter: AtpFilter = {}): SQL {
  const open = list(OPEN_SO_STATUSES);
  // Apply customer reach before aggregating. Legacy stock can lack a customer even for an assigned SKU.
  const stockScope = inFilter('i.client_id', filter.clientIds);
  const orderScope = inFilter('o.client_id', filter.clientIds);
  const purchaseScope = inFilter('p.client_id', filter.clientIds);
  return sql`
    WITH kto AS (
      SELECT p.id AS kit_id FROM products p
      WHERE p.is_kit AND p.kit_type = 'Kit to Order'
        AND EXISTS (SELECT 1 FROM kit_components kc WHERE kc.kit_product_id = p.id AND kc.quantity > 0)
    ),
    kit_demand AS (
      SELECT kc.component_product_id AS product_id, o.warehouse_id,
        SUM(GREATEST(l.quantity - l.cancelled_quantity - l.shipped_quantity, 0) * kc.quantity) AS qty
      FROM order_lines l JOIN shipment_orders o ON o.id = l.order_id
        JOIN kto ON kto.kit_id = l.product_id
        JOIN kit_components kc ON kc.kit_product_id = l.product_id AND kc.quantity > 0
      WHERE o.deleted_at IS NULL${orderScope} AND o.status IN (${open}) AND l.kit_parent_line_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM order_lines c WHERE c.kit_parent_line_id = l.id)
      GROUP BY kc.component_product_id, o.warehouse_id
    ),
    keys AS (
      SELECT product_id, warehouse_id FROM inventory WHERE on_hand > 0${inFilter('client_id', filter.clientIds)}
      UNION SELECT l.product_id, o.warehouse_id FROM order_lines l JOIN shipment_orders o ON o.id = l.order_id
        WHERE o.deleted_at IS NULL${orderScope} AND o.status IN (${open})
      UNION SELECT l.product_id, p.warehouse_id FROM purchase_order_lines l JOIN purchase_orders p ON p.id = l.purchase_order_id
        WHERE p.status IN (${list(OPEN_PO_STATUSES)})${purchaseScope}
      UNION SELECT product_id, warehouse_id FROM kit_demand
    ),
    base AS (
      SELECT k.product_id, k.warehouse_id, pr.client_id,
      COALESCE((SELECT SUM(i.on_hand) FROM inventory i WHERE i.product_id = k.product_id AND i.warehouse_id = k.warehouse_id${stockScope}), 0) AS total,
      COALESCE((SELECT SUM(i.damaged) FROM inventory i WHERE i.product_id = k.product_id AND i.warehouse_id = k.warehouse_id${stockScope}), 0) AS damaged,
      COALESCE((SELECT SUM(a.qty) FROM inventory_allocations a JOIN inventory i ON i.id = a.inventory_id
        WHERE i.product_id = k.product_id AND i.warehouse_id = k.warehouse_id${stockScope} AND a.order_line_id IS NOT NULL
          AND a.status IN ('Allocated','Picked','Sorted','Packed','Loaded')), 0) AS allocated_so,
      COALESCE((SELECT SUM(l.quantity - l.cancelled_quantity - l.shipped_quantity) FROM order_lines l JOIN shipment_orders o ON o.id = l.order_id
        WHERE l.product_id = k.product_id AND o.warehouse_id = k.warehouse_id AND o.deleted_at IS NULL${orderScope}
          AND o.status IN (${open})), 0)
        + COALESCE((SELECT kd.qty FROM kit_demand kd WHERE kd.product_id = k.product_id AND kd.warehouse_id = k.warehouse_id), 0) AS open_so,
      COALESCE((SELECT SUM(GREATEST(l.ordered_quantity - l.received_quantity, 0) * l.uom_quantity) FROM purchase_order_lines l
        JOIN purchase_orders p ON p.id = l.purchase_order_id
        WHERE l.product_id = k.product_id AND p.warehouse_id = k.warehouse_id AND p.status IN (${list(OPEN_PO_STATUSES)})${purchaseScope}), 0) AS open_po,
      COALESCE((SELECT SUM(i.on_hand - i.damaged) FROM inventory i JOIN locations loc ON loc.id = i.location_id
        WHERE i.product_id = k.product_id AND i.warehouse_id = k.warehouse_id${stockScope} AND NOT loc.prevent_inventory_sync), 0) AS on_hand,
      COALESCE((SELECT SUM(i.on_hand - i.allocated) FROM inventory i JOIN locations loc ON loc.id = i.location_id
        WHERE i.product_id = k.product_id AND i.warehouse_id = k.warehouse_id${stockScope} AND i.status = 'Stock' AND i.damage_reason IS NULL
          AND NOT loc.prevent_allocation AND NOT loc.is_locked AND loc.is_active), 0) AS pickable
      FROM keys k JOIN products pr ON pr.id = k.product_id
      WHERE true${inFilter('k.warehouse_id', filter.warehouseIds)}${inFilter('pr.client_id', filter.clientIds)}${withComponents('k.product_id', filter.productIds)}
    ),
    kit_build AS (
      SELECT kc.kit_product_id AS kit_id, b.warehouse_id,
        COUNT(*) < (SELECT COUNT(*) FROM kit_components x WHERE x.kit_product_id = kc.kit_product_id AND x.quantity > 0) AS missing,
        MIN(FLOOR((b.total - b.damaged - b.open_so)::numeric / kc.quantity)) AS cur,
        MIN(FLOOR((b.total - b.damaged - b.open_so + b.open_po)::numeric / kc.quantity)) AS planned,
        MIN(FLOOR((b.on_hand - b.open_so)::numeric / kc.quantity)) AS sellable,
        MIN(FLOOR(b.pickable::numeric / kc.quantity)) AS pickable
      FROM kit_components kc JOIN kto ON kto.kit_id = kc.kit_product_id
        JOIN base b ON b.product_id = kc.component_product_id
      WHERE kc.quantity > 0
      GROUP BY kc.kit_product_id, b.warehouse_id
    ),
    kit_rows AS (
      SELECT kb.kit_id, kb.warehouse_id,
        (CASE WHEN kb.missing THEN LEAST(kb.cur, 0) ELSE kb.cur END)::bigint AS cur,
        (CASE WHEN kb.missing THEN LEAST(kb.planned, 0) ELSE kb.planned END)::bigint AS planned,
        (CASE WHEN kb.missing THEN LEAST(kb.sellable, 0) ELSE kb.sellable END)::bigint AS sellable,
        (CASE WHEN kb.missing THEN 0 ELSE GREATEST(kb.pickable, 0) END)::bigint AS pickable,
        COALESCE((SELECT SUM(l.quantity - l.cancelled_quantity - l.shipped_quantity) FROM order_lines l JOIN shipment_orders o ON o.id = l.order_id
          WHERE l.product_id = kb.kit_id AND o.warehouse_id = kb.warehouse_id AND o.deleted_at IS NULL${orderScope}
            AND l.kit_parent_line_id IS NULL AND o.status IN (${open})), 0) AS open_so,
        COALESCE((SELECT SUM(GREATEST(l.allocated_quantity - l.shipped_quantity, 0)) FROM order_lines l JOIN shipment_orders o ON o.id = l.order_id
          WHERE l.product_id = kb.kit_id AND o.warehouse_id = kb.warehouse_id AND o.deleted_at IS NULL${orderScope}
            AND l.kit_parent_line_id IS NULL AND o.status IN (${open})), 0) AS allocated_so
      FROM kit_build kb
    )
    SELECT b.product_id AS "productId", b.warehouse_id AS "warehouseId", b.client_id AS "clientId",
      b.total, b.damaged, b.allocated_so AS "allocatedSo", b.open_so AS "openSo", b.open_po AS "openPo",
      b.on_hand AS "onHand", b.pickable
    FROM base b
    WHERE b.product_id NOT IN (SELECT kit_id FROM kto)${inFilter('b.product_id', filter.productIds)}
    UNION ALL
    SELECT r.kit_id, r.warehouse_id, pr.client_id,
      r.cur + r.open_so, 0, r.allocated_so, r.open_so, r.planned - r.cur, r.sellable + r.open_so, r.pickable
    FROM kit_rows r JOIN products pr ON pr.id = r.kit_id
    WHERE true${inFilter('pr.client_id', filter.clientIds)}${inFilter('r.kit_id', filter.productIds)}
    ORDER BY 1, 2`;
}

export async function getAtp(tx: Tx, filter: AtpFilter = {}): Promise<AtpRow[]> {
  return (await dbAll<AtpComponents>(tx, atpComponentsSql(filter))).map((r) =>
    computeAtp({
      ...r,
      total: Number(r.total),
      damaged: Number(r.damaged),
      allocatedSo: Number(r.allocatedSo),
      openSo: Number(r.openSo),
      openPo: Number(r.openPo),
      onHand: Number(r.onHand),
      pickable: Number(r.pickable),
    }),
  );
}
