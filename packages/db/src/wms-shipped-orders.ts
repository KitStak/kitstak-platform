/**
 * Shipped WMS orders per calendar month in UTC: the number the WMS order allowance is billed on
 * (10,000 shipped orders a month per warehouse, pooled across the organization's warehouses,
 * `wmsOverage` in @kitstak/billing/catalog). Read by the billing jobs and the Portal billing page.
 *
 * THE RULE. A shipped order is a row of the organization's `shipment_orders` that
 *   - has `shipped_at` inside the month (UTC, start inclusive, end exclusive),
 *   - has status Shipped, Partially Shipped or Delivered,
 *   - is not deleted (`deleted_at` is null).
 *
 * Why `shipped_at`. The WMS writes it in one place only: `shipOne` in
 * apps/wms/src/server/domain/shipping/ship.ts, at the moment an order leaves "Ready to Ship" for
 * "Shipped" or "Partially Shipped". That step runs once per order (the WMS state machine lets a
 * Partially Shipped order go on to Shipped only, never back to Ready to Ship), so `shipped_at` is the
 * time of the order's FIRST shipment. An order therefore counts once, in the month it first shipped,
 * and never again when it is delivered later. It is the ship date the person confirmed (the ship
 * dialog may backdate it), the same date the WMS reports and its 3PL client billing use.
 *
 * Why not the labels (`shipments`): an order type may ship without a label, and one order can have
 * many labels (packages), so labels would miss orders or count them twice.
 *
 * Why the status filter: a cancelled order never gets `shipped_at`, but the filter keeps the rule
 * honest if one ever did. "Delivered" keeps an order counted after the carrier delivers it.
 *
 * `shipped_at` is an ISO string in UTC (`Date.toISOString()`), like every WMS time. ISO strings in
 * UTC sort as times, so the month is compared as text, as the WMS analytics do. A cast would throw on
 * one odd row; text comparison never does.
 */
import { sql, type SQL } from 'drizzle-orm';
import { assertWmsSchemaName, isWmsSchemaName, wmsTable } from './wms-tenants';

/** Statuses an order can have once it has shipped. Constants only, never user input. */
export const WMS_SHIPPED_ORDER_STATUSES = ['Shipped', 'Partially Shipped', 'Delivered'] as const;

/** Any Drizzle Postgres database or transaction (node-postgres, postgres-js or PGlite). */
export interface ShippedOrdersExecutor {
  execute(query: SQL): PromiseLike<unknown>;
}

const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** '2026-11' for any moment in November 2026, UTC. */
export function utcMonthKey(date: Date): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** True for 'YYYY-MM'. */
export function isUtcMonthKey(value: string): boolean {
  return MONTH_RE.test(value);
}

/** The first moment of the month and the first moment of the next one, both UTC. Throws on a bad key. */
export function utcMonthBounds(month: string): { readonly start: Date; readonly end: Date } {
  const match = MONTH_RE.exec(month);
  if (!match) throw new Error(`Not a month (YYYY-MM): ${JSON.stringify(month)}`);
  const year = Number(match[1]);
  const index = Number(match[2]) - 1;
  return { start: new Date(Date.UTC(year, index, 1)), end: new Date(Date.UTC(year, index + 1, 1)) };
}

/** '2026-10' for '2026-11', '2025-12' for '2026-01'. */
export function previousUtcMonthKey(month: string): string {
  const { start } = utcMonthBounds(month);
  return utcMonthKey(new Date(start.getTime() - 1));
}

function rowsOf<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  if (result !== null && typeof result === 'object' && Array.isArray((result as { rows?: unknown }).rows)) {
    return (result as { rows: T[] }).rows;
  }
  return [];
}

/**
 * The count query for one WMS schema and one month. Exported for the WMS app, which passes `wms`.
 * `from` starts the count later inside the month (the end of a free trial). A `from` at or past the
 * month's end counts nothing.
 */
export function shippedOrdersSql(schemaName: string, month: string, options?: { from?: Date | null }): SQL {
  const bounds = utcMonthBounds(month);
  const end = bounds.end;
  const start = options?.from && options.from.getTime() > bounds.start.getTime() ? options.from : bounds.start;
  const statuses = sql.raw(WMS_SHIPPED_ORDER_STATUSES.map((status) => `'${status}'`).join(', '));
  return sql`SELECT count(*)::int AS "count" FROM ${wmsTable(assertWmsSchemaName(schemaName), 'shipment_orders')}
    WHERE "shipped_at" >= ${start.toISOString()} AND "shipped_at" < ${end.toISOString()}
      AND "status" IN (${statuses}) AND "deleted_at" IS NULL`;
}

/**
 * Shipped orders of one organization in one UTC month ('2026-11'). 0 when the organization has no
 * active WMS warehouse yet. `from` counts only orders shipped at or after it (see `shippedOrdersSql`).
 * Read only. Throws on a bad month key or a database error, so a billing job never mistakes a failed
 * read for a quiet month.
 */
export async function countWmsShippedOrders(
  db: ShippedOrdersExecutor,
  orgId: string,
  month: string,
  options?: { from?: Date | null },
): Promise<number> {
  const { end } = utcMonthBounds(month);
  if (options?.from && options.from.getTime() >= end.getTime()) return 0;
  if (!UUID_RE.test(orgId)) return 0;
  const tenants = rowsOf<{ schemaName: string }>(
    await db.execute(
      sql`SELECT "schema_name" AS "schemaName" FROM "core"."wms_tenants" WHERE "org_id" = ${orgId} AND "status" = 'active' LIMIT 1`,
    ),
  );
  const schemaName = tenants[0]?.schemaName;
  if (!schemaName || !isWmsSchemaName(schemaName)) return 0;
  const [row] = rowsOf<{ count: number | string }>(await db.execute(shippedOrdersSql(schemaName, month, options)));
  return Number(row?.count ?? 0);
}
