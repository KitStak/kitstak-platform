/**
 * Write-through sync of WMS business masters into the shared core registry
 * (BLUEPRINT.md §2.4, adapted): wms.clients → core.customers and wms.products
 * (identity fields only) → core.items, in the SAME transaction as the WMS write.
 *
 * Deliberate deviation from the blueprint's "compatibility view" idea: WMS read
 * paths STAY on wms.clients / wms.products. Replacing wms.clients with a view
 * over core.customers would have to reproduce every WMS-only column, break
 * drizzle's table metadata (inserts/updates against a view), and put a shared
 * table in the hot path of 500+ routes. A write-through hook is lower risk: the
 * WMS tables remain the operational source of truth, and core gets an
 * eventually-identical identity copy updated transactionally on every create /
 * update / status change / delete.
 *
 * Id mapping: wms ids are text columns holding uuid strings, and the SAME value
 * is used as the core uuid PK (core.customers.id = wms.clients.id::uuid), so no
 * mapping table is needed. wms.products carries core_item_id (set here) because
 * core.items generates its own PK.
 *
 * Other apps write core.customers too (Ledger adds customers directly), so this file never deletes or overwrites a row it does not own: a new client cannot take a code
 * another core customer holds (coreCodeHolder), a code held by a different row is a conflict, and
 * deleting a client archives its core row instead of removing it (architecture findings AF-02, AF-03).
 *
 * The seed may mirror its own clients but cannot infer ownership from a missing WMS row.
 */
import { and, eq, ne, sql } from 'drizzle-orm';
import { customers as coreCustomers, items as coreItems } from '@kitstak/db/schema';
import type { AppDb } from '@/server/api/db';
import { AppError } from '@/server/api/errors';
import { warehouseOrgId } from '@/server/auth/credentials';
import * as s from '@/server/db/schema';

/** Blank-padded WMS text fields become NULL in core (core columns are nullable). */
const opt = (value: string | null | undefined): string | null => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
};

const asJson = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {};

/**
 * The core.customers row of this org whose code matches `code` case-insensitively (as WMS and Ledger
 * compare codes), live or archived, other than `exceptId`. A new client may not take that code:
 * the row may be another app's customer, with its invoices, or a deleted client's history.
 */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function coreCodeHolder(
  tx: AppDb,
  code: string,
  exceptId?: string,
  orgIdHint?: string,
): Promise<{ id: string; code: string; name: string; archived: boolean } | null> {
  const orgId = orgIdHint ?? (await warehouseOrgId(tx));
  const held = (
    await tx
      .select({
        id: coreCustomers.id,
        code: coreCustomers.code,
        name: coreCustomers.name,
        deletedAt: coreCustomers.deletedAt,
      })
      .from(coreCustomers)
      .where(
        and(
          eq(coreCustomers.orgId, orgId),
          sql`upper(${coreCustomers.code}) = upper(${code})`,
          // core ids are uuids: an id that is not one matches no row, and Postgres would reject it.
          exceptId && UUID_PATTERN.test(exceptId) ? ne(coreCustomers.id, exceptId) : undefined,
        ),
      )
      .orderBy(sql`${coreCustomers.deletedAt} is not null`, coreCustomers.id)
      .limit(1)
  )[0];
  return held ? { id: held.id, code: held.code, name: held.name, archived: held.deletedAt !== null } : null;
}

/**
 * Upserts the core.customers row for one wms.clients row (keyed by the shared uuid) for live rows only. When another core row holds the same code, nothing is deleted: the save fails with a
 * conflict, because that row may belong to another app (Ledger) and carry its invoices.
 */
export async function syncClientToCore(tx: AppDb, clientId: string, orgIdHint?: string): Promise<void> {
  const row = (await tx.select().from(s.clients).where(eq(s.clients.id, clientId)).limit(1))[0];
  if (!row) return;
  const orgId = orgIdHint ?? (await warehouseOrgId(tx));
  // Exact match, as the unique constraint is: codes that differ only in case already live side by side.
  const holder = (
    await tx
      .select({ name: coreCustomers.name })
      .from(coreCustomers)
      .where(
        and(eq(coreCustomers.orgId, orgId), eq(coreCustomers.code, row.code), ne(coreCustomers.id, row.id)),
      )
      .limit(1)
  )[0];
  if (holder)
    throw new AppError(
      'DUPLICATE',
      `Client ${row.code} could not be saved: the customer ${holder.name} in another KitStak app uses the same code. Ask KitStak support to link the two.`,
    );
  const identity = {
    orgId,
    code: row.code,
    name: row.name,
    officialName: opt(row.officialName),
    contactName: opt(row.contactName),
    contactEmail: opt(row.contactEmail),
    phone: opt(row.phone),
    taxId: opt(row.taxId),
    currency: row.currency,
    billingPlan: row.billingPlan,
    status: row.status,
    settings: asJson(row.settings),
    customFields: asJson(row.customFields),
  };
  const saved = await tx
    .insert(coreCustomers)
    .values({ id: row.id, ...identity })
    .onConflictDoUpdate({
      target: coreCustomers.id,
      set: {
        ...identity,
        updatedAt: new Date(),
        version: sql`${coreCustomers.version}+1`,
      },
      setWhere: and(eq(coreCustomers.orgId, orgId), sql`${coreCustomers.deletedAt} is null`),
    })
    .returning({ id: coreCustomers.id });
  if (!saved.length)
    throw new AppError(
      'INVALID_STATE',
      'The customer cannot be updated. Check the organization or restore the archived client.',
    );
}

/**
 * Archives the core.customers row of a deleted wms client. The row stays, so invoices, projects,
 * CRM links and items in other apps keep pointing at a real customer. Its code stays taken
 * (coreCodeHolder).
 */
export async function removeClientFromCore(tx: AppDb, clientId: string): Promise<void> {
  const orgId = await warehouseOrgId(tx);
  await tx
    .update(coreCustomers)
    .set({ deletedAt: new Date(), updatedAt: new Date(), version: sql`${coreCustomers.version}+1` })
    .where(and(eq(coreCustomers.orgId, orgId), eq(coreCustomers.id, clientId)));
}

/**
 * Upserts the core.items identity row for one wms.products row and stamps
 * wms.products.core_item_id. The owning core.customers row is created on demand
 * (worlds/fixtures insert wms.clients directly, bypassing the clients repo).
 * Returns the core item id (null when the product does not exist).
 */
export async function syncProductToCore(
  tx: AppDb,
  productId: string,
  orgIdHint?: string,
): Promise<string | null> {
  const row = (await tx.select().from(s.products).where(eq(s.products.id, productId)).limit(1))[0];
  if (!row) return null;
  const orgId = orgIdHint ?? (await warehouseOrgId(tx));
  const customer = (
    await tx
      .select({ id: coreCustomers.id })
      .from(coreCustomers)
      .where(and(eq(coreCustomers.orgId, orgId), eq(coreCustomers.id, row.clientId)))
      .limit(1)
  )[0];
  if (!customer) await syncClientToCore(tx, row.clientId, orgId);
  const identity = {
    orgId,
    customerId: row.clientId,
    sku: row.sku,
    name: row.name,
    barcode: opt(row.barcode),
    uom: row.uom,
    isKit: row.isKit,
    status: row.status,
    category: opt(row.category),
  };
  if (row.coreItemId) {
    const [reserved] = await tx
      .select({ id: coreItems.id })
      .from(coreItems)
      .where(
        and(
          eq(coreItems.orgId, orgId),
          eq(coreItems.customerId, row.clientId),
          eq(coreItems.sku, row.sku),
          ne(coreItems.id, row.coreItemId),
        ),
      )
      .limit(1);
    if (reserved)
      throw new AppError(
        'DUPLICATE',
        'This SKU belongs to another current or archived product. Choose a different SKU.',
      );
    // Never silently rebind a stale pointer to a different identity based on SKU.
    const updated = await tx
      .update(coreItems)
      .set({ ...identity, deletedAt: null, version: sql`${coreItems.version}+1`, updatedAt: new Date() })
      .where(
        and(
          eq(coreItems.id, row.coreItemId),
          eq(coreItems.orgId, orgId),
          eq(coreItems.customerId, row.clientId),
        ),
      )
      .returning({ id: coreItems.id });
    if (updated[0]) return updated[0].id;
    throw new AppError('INVALID_STATE', 'Check the product link before updating this SKU.');
  }
  const upserted = (
    await tx
      .insert(coreItems)
      .values(identity)
      .onConflictDoUpdate({
        target: [coreItems.orgId, coreItems.customerId, coreItems.sku],
        set: { ...identity, deletedAt: null, version: sql`${coreItems.version}+1`, updatedAt: new Date() },
      })
      .returning({ id: coreItems.id })
  )[0];
  if (row.coreItemId !== upserted.id)
    await tx.update(s.products).set({ coreItemId: upserted.id }).where(eq(s.products.id, productId));
  return upserted.id;
}

/** Preserve the canonical UUID for history and future reuse of this exact customer SKU. */
export async function archiveProductInCore(
  tx: AppDb,
  coreItemId: string | null,
  clientId: string,
): Promise<void> {
  if (!coreItemId) return;
  const orgId = await warehouseOrgId(tx);
  const saved = await tx
    .update(coreItems)
    .set({ deletedAt: new Date(), updatedAt: new Date(), version: sql`${coreItems.version}+1` })
    .where(and(eq(coreItems.orgId, orgId), eq(coreItems.customerId, clientId), eq(coreItems.id, coreItemId)))
    .returning({ id: coreItems.id });
  if (!saved.length) throw new AppError('INVALID_STATE', 'Check the product link before deleting this SKU.');
}

/** Preserve archived customers and customers created by other applications. */
export async function syncAllClientsToCore(tx: AppDb): Promise<void> {
  const orgId = await warehouseOrgId(tx);
  const ids = (await tx.select({ id: s.clients.id }).from(s.clients)).map((r) => r.id);
  const archived = new Set(
    (
      await tx
        .select({ id: coreCustomers.id })
        .from(coreCustomers)
        .where(and(eq(coreCustomers.orgId, orgId), sql`${coreCustomers.deletedAt} is not null`))
    ).map((r) => r.id),
  );
  for (const id of ids) if (!archived.has(id)) await syncClientToCore(tx, id, orgId);
}

/** Seed hook: mirrors every wms product into core.items (after syncAllClientsToCore). */
export async function syncAllProductsToCore(tx: AppDb): Promise<void> {
  const orgId = await warehouseOrgId(tx);
  const ids = (await tx.select({ id: s.products.id }).from(s.products)).map((r) => r.id);
  for (const id of ids) await syncProductToCore(tx, id, orgId);
}
