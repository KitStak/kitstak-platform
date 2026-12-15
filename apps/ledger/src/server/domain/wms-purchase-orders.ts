/**
 * WMS purchase orders for the bill match (docs/ledger/SPEC.md 4.7.2, 9.3). Read only, fail soft.
 *
 * One separate warehouse per organization: the schema comes from `core.wms_tenants` for this
 * workspace only (the platform org keeps `wms`, every other org `wms_<org hex>`), and every table
 * name goes through `wmsTable`, which validates the schema before it is used as an identifier. An
 * org without the WMS module, without a warehouse, or on a database without WMS reads as "no WMS":
 * the match section is hidden and nothing else changes. WMS ids are text; money is float dollars,
 * turned into cents in SQL with `round(x::numeric * 100)`. Ledger never writes a warehouse schema.
 *
 * The warehouse schemas have no Ledger policy, so the plain role of the database guard cannot read
 * them: each read runs `asSystem` with its own org filter (the schema is the org's own).
 */
import { integration } from '@kitstak/capabilities/registry';
import 'server-only';
import { sql, type SQL } from 'drizzle-orm';
import { findWmsTenantSchema, isWmsSchemaName, wmsTable } from '@kitstak/db/wms-tenants';
import { listApprovedWmsBills } from '@kitstak/db/wms-bills';
import { db } from '@/server/db';
import { asSystem, scoped } from '@/server/db/scope';
import { orgSiblingLevel } from '@/server/entitlements';
import type { SiblingUse } from '@kitstak/entitlements';
import { isUuid, type DomainContext } from './_shared';

export interface PoLineOption {
  readonly id: string;
  readonly poCode: string;
  readonly vendorName: string | null;
  readonly sku: string | null;
  readonly productName: string | null;
  readonly orderedQty: number;
  readonly receivedQty: number;
  readonly unitCostCents: string | null;
}

export interface PoLineFacts {
  readonly id: string;
  readonly poCode: string;
  readonly receivedQty: number;
  readonly unitCostCents: bigint | null;
}

function siblingRead<T extends Record<string, unknown>>(query: SQL) {
  return asSystem(
    'sibling read: this workspace own warehouse purchase orders for the bill match (WMS schemas have no Ledger policy)',
    () => db.execute<T>(query),
  );
}

function softFail(where: string, error: unknown): void {
  console.error(`[ledger] WMS read failed (${where})`, error instanceof Error ? error.message : error);
}

/**
 * The workspace's warehouse schema when it has the WMS module and purchase orders, else null. Never
 * throws. `read` (checking a bill against what was received, and showing its matches) works with a
 * view only WMS; `write` (matching a line to a new purchase order) needs full access (CR-4).
 */
export const wmsPurchaseSchema = scoped(async function wmsPurchaseSchema(
  ctx: DomainContext,
  use: SiblingUse = 'write',
): Promise<string | null> {
  try {
    if ((await orgSiblingLevel(ctx.orgId, ...integration('ledger.wms.purchase_orders', use))) === 'off')
      return null;
    const exists = await siblingRead<{ ok: boolean }>(
      sql`select to_regclass('core.wms_tenants') is not null as ok`,
    );
    if (!exists.rows[0]?.ok) return null;
    const schema = await asSystem(
      'sibling read: this workspace own warehouse purchase orders for the bill match (WMS schemas have no Ledger policy)',
      () => findWmsTenantSchema(db, ctx.orgId),
    );
    if (!schema || !isWmsSchemaName(schema)) return null;
    const tables = await siblingRead<{ ok: boolean }>(
      sql`select (to_regclass(${`"${schema}"."purchase_order_lines"`}) is not null and to_regclass(${`"${schema}"."purchase_orders"`}) is not null and to_regclass(${`"${schema}"."receipts"`}) is not null) as ok`,
    );
    return tables.rows[0]?.ok ? schema : null;
  } catch (error) {
    softFail('schema', error);
    return null;
  }
});

/** Received quantity: the live receipts on the line, else the line's own received count. */
const receivedSql = (schema: string) =>
  sql`coalesce((select sum(r.quantity) from ${wmsTable(schema, 'receipts')} r where r.purchase_order_line_id = l.id and r.cancelled_at is null), l.received_quantity, 0)::int`;

/** Purchase order lines to point a bill line at, newest orders first, searched by code, vendor, SKU or name. */
export const searchPoLines = scoped(async function searchPoLines(
  ctx: DomainContext,
  q: string,
  limit = 40,
  purchaseOrderId?: string,
): Promise<readonly PoLineOption[]> {
  const schema = await wmsPurchaseSchema(ctx);
  if (!schema) return [];
  const term = q.trim().slice(0, 60);
  const like = `%${term.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
  try {
    const result = await siblingRead<{
      id: string;
      po_code: string;
      vendor_name: string | null;
      sku: string | null;
      name: string | null;
      ordered: number | null;
      received: number;
      cost: string | null;
    }>(
      sql`select l.id, po.code as po_code, po.vendor_name, p.sku, p.name, l.ordered_quantity as ordered, ${receivedSql(schema)} as received,
                 case when l.unit_cost is null then null else round(l.unit_cost::numeric * 100)::bigint::text end as cost
            from ${wmsTable(schema, 'purchase_order_lines')} l
            join ${wmsTable(schema, 'purchase_orders')} po on po.id = l.purchase_order_id
            left join ${wmsTable(schema, 'products')} p on p.id = l.product_id
           where po.cancelled_at is null
             ${purchaseOrderId !== undefined ? sql`and po.id=${purchaseOrderId}` : sql``}
             ${term ? sql`and (po.code ilike ${like} or po.vendor_name ilike ${like} or p.sku ilike ${like} or p.name ilike ${like})` : sql``}
           order by po.code desc, p.sku
           limit ${Math.min(Math.max(limit, 1), 100)}`,
    );
    return result.rows.map((row) => ({
      id: row.id,
      poCode: row.po_code,
      vendorName: row.vendor_name,
      sku: row.sku,
      productName: row.name,
      orderedQty: Number(row.ordered ?? 0),
      receivedQty: Number(row.received ?? 0),
      unitCostCents: row.cost,
    }));
  } catch (error) {
    softFail('search', error);
    return [];
  }
});

/** What the warehouse has for each purchase order line id. Missing lines are left out. Null when there is no WMS. */
export const poLineFacts = scoped(async function poLineFacts(
  ctx: DomainContext,
  ids: readonly string[],
): Promise<Map<string, PoLineFacts> | null> {
  const wanted = [...new Set(ids.filter(isUuid))];
  const schema = await wmsPurchaseSchema(ctx, 'read');
  if (!schema) return null;
  if (wanted.length === 0) return new Map();
  try {
    const result = await siblingRead<{ id: string; po_code: string; received: number; cost: string | null }>(
      sql`select l.id, po.code as po_code, ${receivedSql(schema)} as received,
                 case when l.unit_cost is null then null else round(l.unit_cost::numeric * 100)::bigint::text end as cost
            from ${wmsTable(schema, 'purchase_order_lines')} l
            join ${wmsTable(schema, 'purchase_orders')} po on po.id = l.purchase_order_id
           where l.id in (${sql.join(
             wanted.map((id) => sql`${id}`),
             sql`, `,
           )})`,
    );
    return new Map(
      result.rows.map((row) => [
        row.id,
        {
          id: row.id,
          poCode: row.po_code,
          receivedQty: Number(row.received ?? 0),
          unitCostCents: row.cost === null ? null : BigInt(row.cost),
        },
      ]),
    );
  } catch (error) {
    softFail('facts', error);
    return null;
  }
});

export interface WmsBillNotInvoiced {
  readonly id: string;
  readonly billNumber: string | null;
  readonly clientName: string | null;
  readonly periodEnd: string;
  readonly totalCents: string;
}

/**
 * Approved warehouse bills with a period end in `month` that are on no live invoice and were not
 * exported to accounting from WMS, which invoices them there (SPEC 4.11 `wms_billed`, F-125). Null when
 * the workspace has no warehouse billing. The bills are read through @kitstak/db/wms-bills. Read only,
 * fail soft.
 */
export const wmsBillsNotInvoiced = scoped(async function wmsBillsNotInvoiced(
  ctx: DomainContext,
  month: string,
): Promise<readonly WmsBillNotInvoiced[] | null> {
  if (!/^\d{4}-\d{2}$/.test(month)) return null;
  try {
    // A read: the checklist shows a view only WMS's approved bills too (CR-4).
    if ((await orgSiblingLevel(ctx.orgId, ...integration('ledger.wms.purchase_orders', 'read'))) === 'off')
      return null;
    const exists = await siblingRead<{ ok: boolean }>(
      sql`select to_regclass('core.wms_tenants') is not null as ok`,
    );
    if (!exists.rows[0]?.ok) return null;
    const schema = await asSystem(
      'sibling read: this workspace own warehouse bills for the close checklist (WMS schemas have no Ledger policy)',
      () => findWmsTenantSchema(db, ctx.orgId),
    );
    if (!schema || !isWmsSchemaName(schema)) return null;
    // The bills themselves through @kitstak/db/wms-bills (null while the warehouse has no bill table);
    // "on no live invoice" is Ledger's own condition on its own tables.
    const bills = await asSystem(
      'sibling read: this workspace own approved warehouse bills for the close checklist (@kitstak/db/wms-bills)',
      () =>
        listApprovedWmsBills(db, {
          schemaName: schema,
          orgId: ctx.orgId,
          withoutExported: true,
          periodMonth: month,
          where: (billId) =>
            sql`not exists (select 1 from ledger.invoice_sources s join ledger.invoices i on i.org_id = s.org_id and i.id = s.invoice_id
                             where s.org_id = ${ctx.orgId}::uuid and s.active and s.source_type = 'wms_bill' and s.source_ref = 'wms:bill:' || ${billId}
                               and i.deleted_at is null and i.status <> 'void')`,
          order: 'period_end',
          limit: 200,
        }),
    );
    return (
      bills?.map((bill) => ({
        id: bill.id,
        billNumber: bill.billNumber,
        clientName: bill.clientName,
        periodEnd: bill.periodEnd,
        totalCents: bill.totalCents,
      })) ?? null
    );
  } catch (error) {
    softFail('bills', error);
    return null;
  }
});
