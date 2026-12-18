/**
 * WMS extension and Core identity changes share one transaction. WMS owns the
 * operational columns, Core owns customer and product identity. An archived
 * customer keeps its code and can only return through explicit restoration.
 */
import {
  saveWarehouseCustomer,
  archiveCustomer,
  saveWarehouseItem,
  archiveWarehouseItem,
} from '@kitstak/db/master-data';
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
          sql`lower(btrim(${coreCustomers.code})) = lower(btrim(${code}))`,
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
export async function syncClientToCore(
  tx: AppDb,
  clientId: string,
  orgIdHint?: string,
  previous?: Pick<typeof s.clients.$inferSelect, 'name' | 'phone'>,
): Promise<void> {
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
  const saved = await saveWarehouseCustomer(
    tx,
    orgId,
    row.id,
    identity,
    previous && { name: previous.name, phone: opt(previous.phone) },
  );
  if (!saved)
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
export async function removeClientFromCore(
  tx: AppDb,
  client: Pick<typeof s.clients.$inferSelect, 'id' | 'code'>,
): Promise<void> {
  const orgId = await warehouseOrgId(tx);
  if (!UUID_PATTERN.test(client.id) || !(await archiveCustomer(tx, orgId, client))) {
    throw new AppError(
      'INVALID_STATE',
      'This client has no matching live customer. Check the customer before deleting the client.',
    );
  }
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
  }
  const saved = await saveWarehouseItem(tx, orgId, row.clientId, row.coreItemId, identity);
  if (!saved) throw new AppError('INVALID_STATE', 'Check the product link before updating this SKU.');
  if (row.coreItemId !== saved)
    await tx.update(s.products).set({ coreItemId: saved }).where(eq(s.products.id, productId));
  return saved;
}

/** Preserve the canonical UUID for history and future reuse of this exact customer SKU. */
export async function archiveProductInCore(
  tx: AppDb,
  coreItemId: string | null,
  clientId: string,
): Promise<void> {
  if (!coreItemId) return;
  const orgId = await warehouseOrgId(tx);
  if (!(await archiveWarehouseItem(tx, orgId, clientId, coreItemId)))
    throw new AppError('INVALID_STATE', 'Check the product link before deleting this SKU.');
}

/** Preserve archived customers and customers created by other applications. */
export async function syncAllClientsToCore(tx: AppDb): Promise<void> {
  const orgId = await warehouseOrgId(tx);
  const ids = await tx
    .select({ id: s.clients.id, name: s.clients.name, phone: s.clients.phone })
    .from(s.clients);
  const archived = new Set(
    (
      await tx
        .select({ id: coreCustomers.id })
        .from(coreCustomers)
        .where(and(eq(coreCustomers.orgId, orgId), sql`${coreCustomers.deletedAt} is not null`))
    ).map((r) => r.id),
  );
  for (const row of ids) if (!archived.has(row.id)) await syncClientToCore(tx, row.id, orgId, row);
}

/** Seed hook: mirrors every wms product into core.items (after syncAllClientsToCore). */
export async function syncAllProductsToCore(tx: AppDb): Promise<void> {
  const orgId = await warehouseOrgId(tx);
  const ids = (await tx.select({ id: s.products.id }).from(s.products)).map((r) => r.id);
  for (const id of ids) await syncProductToCore(tx, id, orgId);
}
