/**
 * Billing lines report (fix list F-21): one row per consolidated fee line of a draft or
 * approved bill, in the viewer's warehouse and client scope. Canceled and failed bills are
 * never charges, so they are left out. Filter by client and period to see one client's bill.
 */
import { sql, type SQL } from 'drizzle-orm';
import type { AppDb } from '@/server/api/db';
import type { AuthContext } from '@/server/auth/context';
import { BILLING_LINES_DEF } from '@/lib/grid-defs/reports/billing';
import {
  clientIn,
  inList,
  runReport,
  warehouseLabel,
  type ReportPage,
  type ReportQuery,
} from './reports-grid';

type Row = Record<string, unknown>;

export function billingLinesSql(auth: AuthContext): SQL {
  return sql`
    SELECT l.id AS "rowId", b.id AS "billId", b.bill_number AS "billNumber", '/billing/reports/' || b.id AS "billHref",
           b.bill_status AS "billStatus", b.client_id AS "clientId", coalesce(b.client_name, c.name) AS "client",
           b.warehouse_id AS "warehouseId", ${warehouseLabel('w')} AS "warehouse",
           k.name AS "contract",
           substr(b.period_start, 1, 10) AS "periodStart", substr(b.period_end, 1, 10) AS "periodEnd",
           b.calculated_at AS "calculatedAt", b.currency AS "currency",
           l.fee_name AS "feeName", l.operation_type AS "operationType", l.charge_by AS "chargeBy",
           l.quantity AS "quantity", l.unit_price AS "unitPrice", l.total_price AS "lineTotal",
           l.min_max_adjustment AS "minMaxAdjustment", l.adjusted_price AS "amount", l.note AS "note"
    FROM billing_report_lines l
    JOIN billing_reports b ON b.id = l.report_id
    JOIN billing_contracts k ON k.id = b.contract_id
    JOIN warehouses w ON w.id = b.warehouse_id
    LEFT JOIN clients c ON c.id = b.client_id
    WHERE l.is_detail = false AND b.calc_status = 'Successful' AND b.bill_status IN ('Draft', 'Approved')
      AND ${inList(sql`b.warehouse_id`, auth.viewScope.warehouseIds)}
      AND ${clientIn(sql`b.client_id`, auth.viewScope.clientIds)}`;
}

export async function listBillingLines(
  db: AppDb,
  auth: AuthContext,
  query: ReportQuery,
): Promise<ReportPage<Row>> {
  return await runReport<Row>(db, billingLinesSql(auth), BILLING_LINES_DEF, query);
}
