/**
 * Hospital locations (Logiwa: "Transfer products from this order to a hospital location" — the
 * dedicated place Report Issue / pack-short stock goes). A hospital is an explicitly designated,
 * active, non-virtual location in the warehouse:
 *   - its Location Group is named "Hospital" (configured on the location, Facility › Locations), or
 *   - its code starts with HOSP (naming convention, e.g. HOSP-01).
 * There is deliberately NO fallback to Returns-area or Return Station bins: those are restock
 * targets for customer returns, and mixing pack-short stock into them corrupts both flows.
 * When a warehouse has no hospital, Report Issue says so and links to Locations.
 *
 * This file lists each hospital with the stock in it (and the pack-short order it is held for),
 * and moves free stock back to a storage / picking location (ledger Inventory Movement + change log).
 */
import { and, eq, gt, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { AppDb } from '@/server/api/db';
import type { Scope } from '@/server/auth/scope';
import * as schema from '@/server/db/schema';
import { changeLog, ledger } from '@/server/domain';
import { DomainError } from '@/server/domain/errors';
import type { DomainCtx } from '@/server/domain/types';
import { validationError } from '@/server/api/errors';
import { dbAll, mapSeq } from '@/server/db/sql';
import { hospitalDesignation, isHospitalLocation } from '@/lib/hospital-locations';

type Ctx = DomainCtx & { readonly scope: Scope };

export {
  HOSPITAL_CODE_PREFIX,
  HOSPITAL_GROUP_NAME,
  hospitalDesignation,
  isHospitalLocation,
  type HospitalCandidate,
} from '@/lib/hospital-locations';

export interface HospitalStockRow {
  readonly inventoryId: string;
  readonly productId: string;
  readonly sku: string;
  readonly productName: string;
  readonly clientName: string | null;
  readonly onHand: number;
  readonly allocated: number;
  readonly free: number;
  readonly lotNumber: string | null;
  readonly status: string;
  readonly damageReason: string | null;
  readonly orders: readonly {
    readonly id: string;
    readonly code: string;
    readonly packShortStatus: string | null;
  }[];
  readonly receivedAt: string;
}

export interface HospitalLocation {
  readonly id: string;
  readonly code: string;
  readonly areaType: string | null;
  readonly locationType: string | null;
  /** How it is designated: by Location Group "Hospital" or by a HOSP* code. */
  readonly designation: 'group' | 'code';
  readonly isDefault: boolean;
  readonly units: number;
  readonly skus: number;
  readonly heldForOrders: number;
  readonly stock: readonly HospitalStockRow[];
}

/** Pure: Damaged stock may not be moved straight into a Picking location (it would be allocatable unreviewed). */
export function moveBackBlockReason(
  stock: { readonly damageReason: string | null },
  target: { readonly areaType: string | null; readonly onlyDamaged?: boolean },
): string | null {
  if (!stock.damageReason) return null;
  if (target.areaType === 'Picking')
    return `This stock is marked Damaged (${stock.damageReason}). Move it to a Storage location for review, not a Picking location.`;
  return null;
}

interface HospitalRow {
  readonly id: string;
  readonly code: string;
  readonly areaType: string | null;
  readonly locationType: string | null;
  readonly designation: 'group' | 'code';
}

/** Every designated hospital in the warehouse, group-designated first, then by code. */
export async function hospitalLocations(db: AppDb, warehouseId: string): Promise<HospitalRow[]> {
  const rows = await db
    .select({
      id: schema.locations.id,
      code: schema.locations.code,
      areaType: schema.locations.areaType,
      locationType: schema.locations.locationType,
      isActive: schema.locations.isActive,
      groupName: schema.lookupValues.name,
    })
    .from(schema.locations)
    .leftJoin(
      schema.lookupValues,
      and(
        eq(schema.lookupValues.id, schema.locations.locationGroupId),
        eq(schema.lookupValues.isActive, true),
      ),
    )
    .where(and(eq(schema.locations.warehouseId, warehouseId), eq(schema.locations.isActive, true)));
  return rows
    .filter(isHospitalLocation)
    .map((r) => ({
      id: r.id,
      code: r.code,
      areaType: r.areaType,
      locationType: r.locationType,
      designation: hospitalDesignation(r) ?? 'code',
    }))
    .sort(
      (a, b) =>
        (a.designation === b.designation ? 0 : a.designation === 'group' ? -1 : 1) ||
        a.code.localeCompare(b.code),
    );
}

/** Is this location id a designated hospital? */
export async function isHospitalLocationId(db: AppDb, locationId: string): Promise<boolean> {
  const r = (
    await db
      .select({
        code: schema.locations.code,
        locationType: schema.locations.locationType,
        isActive: schema.locations.isActive,
        groupName: schema.lookupValues.name,
      })
      .from(schema.locations)
      .leftJoin(
        schema.lookupValues,
        and(
          eq(schema.lookupValues.id, schema.locations.locationGroupId),
          eq(schema.lookupValues.isActive, true),
        ),
      )
      .where(eq(schema.locations.id, locationId))
      .limit(1)
  )[0];
  return r ? isHospitalLocation(r) : false;
}

// Legacy inventory can have no client. A restricted user needs an explicit
// owner on the stock bucket matching the product owner, even when moving it.
function stockOwner(scope: Scope) {
  if (scope.clientIds === 'all') return undefined;
  return and(
    inArray(schema.inventory.clientId, [...scope.clientIds]),
    eq(schema.inventory.clientId, schema.products.clientId),
  );
}

async function stockUnits(
  db: AppDb,
  scope: Scope,
  warehouseId: string,
  locationIds: string[],
  productId?: string,
) {
  if (!locationIds.length) return 0;
  const [row] = await db
    .select({ units: sql`coalesce(sum(${schema.inventory.onHand}), 0)`.mapWith(Number) })
    .from(schema.inventory)
    .innerJoin(schema.products, eq(schema.products.id, schema.inventory.productId))
    .where(
      and(
        eq(schema.inventory.warehouseId, warehouseId),
        inArray(schema.inventory.locationId, locationIds),
        gt(schema.inventory.onHand, 0),
        productId ? eq(schema.inventory.productId, productId) : undefined,
        stockOwner(scope),
      ),
    );
  return row?.units ?? 0;
}

/** Dashboard and warehouse picker both use the same stock scope as the hospital list. */
export async function hospitalSummary(db: AppDb, scope: Scope, warehouseId: string) {
  if (!scope.warehouseIds.includes(warehouseId)) throw new DomainError('NOT_FOUND', 'Warehouse not found');
  const locs = await hospitalLocations(db, warehouseId);
  const units = await stockUnits(
    db,
    scope,
    warehouseId,
    locs.map((l) => l.id),
  );
  return { warehouseId, hospitals: locs.length, units };
}

export async function hospitalWarehouses(
  db: AppDb,
  scope: Scope,
): Promise<{ readonly warehouseId: string; readonly hospitals: number; readonly units: number }[]> {
  return await mapSeq(scope.warehouseIds, (warehouseId) => hospitalSummary(db, scope, warehouseId));
}

export async function listHospitals(
  db: AppDb,
  scope: Scope,
  warehouseId: string,
): Promise<HospitalLocation[]> {
  if (!scope.warehouseIds.includes(warehouseId)) throw new DomainError('NOT_FOUND', 'Warehouse not found');
  const locs = await hospitalLocations(db, warehouseId);
  if (locs.length === 0) return [];
  const rows = await db
    .select({
      inv: schema.inventory,
      sku: schema.products.sku,
      name: schema.products.name,
      clientName: schema.clients.name,
    })
    .from(schema.inventory)
    .innerJoin(schema.products, eq(schema.products.id, schema.inventory.productId))
    .leftJoin(schema.clients, eq(schema.clients.id, schema.inventory.clientId))
    .where(
      and(
        inArray(
          schema.inventory.locationId,
          locs.map((l) => l.id),
        ),
        eq(schema.inventory.warehouseId, warehouseId),
        gt(schema.inventory.onHand, 0),
        stockOwner(scope),
      ),
    );
  const invIds = rows.map((r) => r.inv.id);
  const allocs = invIds.length
    ? await db
        .select({
          inventoryId: schema.inventoryAllocations.inventoryId,
          orderId: schema.shipmentOrders.id,
          code: schema.shipmentOrders.code,
          ps: schema.shipmentOrders.packShortStatus,
        })
        .from(schema.inventoryAllocations)
        .innerJoin(schema.shipmentOrders, eq(schema.shipmentOrders.id, schema.inventoryAllocations.orderId))
        .where(
          and(
            eq(schema.shipmentOrders.warehouseId, warehouseId),
            scope.clientIds === 'all'
              ? undefined
              : inArray(schema.shipmentOrders.clientId, [...scope.clientIds]),
            inArray(schema.inventoryAllocations.inventoryId, invIds),
            inArray(schema.inventoryAllocations.status, ['Allocated', 'Picked', 'Sorted']),
          ),
        )
    : [];
  const byInv = new Map<string, { id: string; code: string; packShortStatus: string | null }[]>();
  for (const a of allocs) {
    const list = byInv.get(a.inventoryId) ?? [];
    if (!list.some((o) => o.id === a.orderId))
      list.push({ id: a.orderId, code: a.code, packShortStatus: a.ps ?? null });
    byInv.set(a.inventoryId, list);
  }
  return locs.map((l, i) => {
    const stock = rows
      .filter((r) => r.inv.locationId === l.id)
      .map((r): HospitalStockRow => ({
        inventoryId: r.inv.id,
        productId: r.inv.productId,
        sku: r.sku,
        productName: r.name,
        clientName: r.clientName ?? null,
        onHand: r.inv.onHand,
        allocated: r.inv.allocated,
        free: Math.max(0, r.inv.onHand - r.inv.allocated),
        lotNumber: r.inv.lotNumber,
        status: r.inv.status,
        damageReason: r.inv.damageReason,
        orders: byInv.get(r.inv.id) ?? [],
        receivedAt: r.inv.receivedAt,
      }))
      .sort((a, b) => a.sku.localeCompare(b.sku));
    return {
      ...l,
      isDefault: i === 0,
      units: stock.reduce((s, x) => s + x.onHand, 0),
      skus: new Set(stock.map((s) => s.productId)).size,
      heldForOrders: new Set(stock.flatMap((s) => s.orders.map((o) => o.id))).size,
      stock,
    };
  });
}

export const moveBackSchema = z.object({
  inventoryId: z
    .string({ error: 'Choose the hospital stock to move' })
    .trim()
    .min(1, 'Choose the hospital stock to move')
    .max(64),
  qty: z.number({ error: 'Enter a quantity' }).int('Enter a whole number').min(1, 'Move at least 1 unit'),
  toLocationId: z.string({ error: 'Choose a location' }).trim().min(1, 'Choose a location').max(64),
  note: z.string().trim().max(500).optional(),
});

/**
 * Move back: free (unallocated) hospital stock to a non-hospital Storage / Picking location in the
 * same warehouse. Ledger Inventory Movement, plus change-log rows on both locations. Damaged stock
 * cannot go to a Picking location.
 */
export async function moveBackFromHospital(
  tx: AppDb,
  ctx: Ctx,
  input: z.output<typeof moveBackSchema>,
): Promise<{ readonly moved: number; readonly toCode: string }> {
  const [stock] = await tx
    .select({ inv: schema.inventory, sku: schema.products.sku })
    .from(schema.inventory)
    .innerJoin(schema.products, eq(schema.products.id, schema.inventory.productId))
    .where(
      and(
        eq(schema.inventory.id, input.inventoryId),
        inArray(schema.inventory.warehouseId, [...ctx.scope.warehouseIds]),
        stockOwner(ctx.scope),
      ),
    )
    .limit(1);
  if (!stock) throw new DomainError('NOT_FOUND', 'Stock not found');
  const { inv, sku } = stock;
  const from = (
    await tx.select().from(schema.locations).where(eq(schema.locations.id, inv.locationId)).limit(1)
  )[0];
  if (!from || from.warehouseId !== inv.warehouseId || !(await isHospitalLocationId(tx, from.id)))
    throw new DomainError('INVALID_STATE', 'This stock is not in a hospital location.');
  const to = (
    await tx.select().from(schema.locations).where(eq(schema.locations.id, input.toLocationId)).limit(1)
  )[0];
  if (!to || to.warehouseId !== inv.warehouseId || !to.isActive)
    throw validationError('Choose an active location in the same warehouse', {
      toLocationId: ['Location is not in this warehouse'],
    });
  if (await isHospitalLocationId(tx, to.id))
    throw validationError('Choose a storage or picking location, not another hospital', {
      toLocationId: ['That is a hospital location'],
    });
  if (to.areaType !== 'Storage' && to.areaType !== 'Picking')
    throw validationError('Choose a Storage or Picking location', {
      toLocationId: [`${to.code} is a ${to.areaType ?? 'non-storage'} location`],
    });
  const blocked = moveBackBlockReason(inv, to);
  if (blocked)
    throw validationError(blocked, { toLocationId: ['Damaged stock cannot go to a Picking location'] });
  const free = inv.onHand - inv.allocated;
  if (free <= 0)
    throw new DomainError(
      'INVALID_STATE',
      'All of this stock is held for a pack-short order. Resolve the pack short and pack the order, or cancel the order, to free it.',
    );
  if (input.qty > free)
    throw validationError(`Max ${free} free unit${free === 1 ? '' : 's'}`, { qty: [`Max ${free}`] });
  const onHandAt = (locationId: string) =>
    stockUnits(tx, ctx.scope, inv.warehouseId, [locationId], inv.productId);
  const toBefore = await onHandAt(to.id);
  const fromBefore = await onHandAt(from.id);
  await ledger.move(tx, ctx, {
    inventoryId: inv.id,
    qty: input.qty,
    toLocationId: to.id,
    toLpId: null,
    type: 'Inventory Movement',
    refs: {
      note: `Hospital move back from ${from.code} to ${to.code}${input.note ? `: ${input.note}` : ''}`,
    },
  });
  const line = { lineEntityType: 'inventory', lineLabel: sku, field: 'onHand' } as const;
  await changeLog.recordLine(tx, ctx, {
    entityType: 'location',
    entityId: from.id,
    entityCode: from.code,
    lineEntityId: inv.id,
    ...line,
    from: fromBefore,
    to: fromBefore - input.qty,
  });
  await changeLog.recordLine(tx, ctx, {
    entityType: 'location',
    entityId: to.id,
    entityCode: to.code,
    lineEntityId: inv.id,
    ...line,
    from: toBefore,
    to: toBefore + input.qty,
  });
  return { moved: input.qty, toCode: to.code };
}

export interface MoveBackTarget {
  readonly id: string;
  readonly code: string;
  readonly detail: string;
  readonly areaType: string;
}

/** Targets for Move back: active, non-hospital Storage / Picking locations. */
export async function moveBackTargets(
  db: AppDb,
  scope: Scope,
  warehouseId: string,
  q: string,
): Promise<MoveBackTarget[]> {
  if (!scope.warehouseIds.includes(warehouseId)) throw new DomainError('NOT_FOUND', 'Warehouse not found');
  const like = `%${q.trim()}%`;
  const hosp = new Set((await hospitalLocations(db, warehouseId)).map((h) => h.id));
  return (
    await dbAll<MoveBackTarget>(
      db,
      sql`SELECT id, code, area_type AS "areaType", coalesce(area_type, '') || ' · ' || coalesce(location_type, '') AS detail FROM locations
    WHERE warehouse_id = ${warehouseId} AND is_active = true AND area_type IN ('Storage', 'Picking') AND code ILIKE ${like} ESCAPE ''
    ORDER BY CASE area_type WHEN 'Picking' THEN 0 ELSE 1 END, code LIMIT 80`,
    )
  )
    .filter((t) => !hosp.has(t.id))
    .slice(0, 50);
}
