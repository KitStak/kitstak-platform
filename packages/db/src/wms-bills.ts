/**
 * The ONE read of WMS bills for another app (KitStak Ledger drafts its invoices from them,
 * docs/ledger/SPEC.md 9.3, F-119): one bill with its lines (`readWmsBillRecord`) and the approved
 * bills of a warehouse (`listApprovedWmsBills`, F-125). Apps never reach into a sibling's schema
 * themselves (ROADMAP T-22): Ledger calls these with the org's warehouse schema from
 * `findWmsTenantSchema`.
 *
 * Every table is qualified with the org's WMS schema (`wmsTable`), and the client is looked up in
 * `core.customers` of the same org only, so a reader never touches another org's warehouse. Read
 * only. `lock: 'share'` reads the bill row `FOR SHARE`: until the reader's transaction ends WMS
 * cannot change the bill (its write waits), which is how Ledger orders a send against a change in
 * WMS. The caller decides the role (Ledger runs these as the owner: WMS schemas have no Ledger
 * policy).
 */
import { sql, type SQL } from 'drizzle-orm';
import { queryFirst, queryRows, type Executor } from './programs/executor';
import { isWmsSchemaName, wmsTable } from './wms-tenants';

// A warehouse may retain an opaque legacy client key. Only an actual UUID
// can identify a Core customer. Never infer a customer from a legacy string.
const customerKey = sql`case when r.client_id ~* '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'
  then core.record_uuid(c.org_id, 'core_customer', r.client_id) end`;

/** One consolidated bill line (detail lines are left out). */
export interface WmsBillLineRecord {
  readonly id: string;
  readonly operationType: string | null;
  readonly feeName: string | null;
  /** The line's price (adjusted when it was adjusted), rounded to cents, as text. */
  readonly priceText: string;
}

export interface WmsBillRecord {
  readonly id: string;
  readonly billNumber: string | null;
  /** The `core.customers` row of the bill's client in this org, or null when it is not one. */
  readonly customerId: string | null;
  /** `YYYY-MM-DD`, or null. */
  readonly periodStart: string | null;
  readonly periodEnd: string;
  /** `Draft`, `Approved` or `Canceled`. */
  readonly status: string;
  /** Approved, with a successful calculation. */
  readonly approved: boolean;
  /** Exported to outside accounting from WMS (F-125): Ledger must not draft it. */
  readonly exported: boolean;
  readonly totalCents: bigint;
  /** Ordered by operation type, fee name and id. */
  readonly lines: readonly WmsBillLineRecord[];
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** True when the warehouse schema has both bill tables (a new warehouse may not have them yet). */
export async function wmsBillTablesExist(db: Executor, schemaName: string): Promise<boolean> {
  if (!isWmsSchemaName(schemaName)) return false;
  const found = await queryFirst<{ ok: boolean }>(
    db,
    sql`select (to_regclass(${`"${schemaName}"."billing_reports"`}) is not null and to_regclass(${`"${schemaName}"."billing_report_lines"`}) is not null) as ok`,
  );
  return Boolean(found?.ok);
}

export interface ReadWmsBillOptions {
  /** `share`: hold the bill row `FOR SHARE` until the caller's transaction ends. */
  readonly lock?: 'share';
}

/**
 * One bill of the org's warehouse with its consolidated lines, or null when it is not there (or
 * has no period end). Throws when a read fails, so the caller can tell "gone" from "not now".
 */
export async function readWmsBillRecord(
  db: Executor,
  input: { readonly schemaName: string; readonly orgId: string; readonly billId: string },
  options: ReadWmsBillOptions = {},
): Promise<WmsBillRecord | null> {
  if (!UUID_RE.test(input.orgId) || !UUID_RE.test(input.billId)) return null;
  const head = await queryFirst<{
    id: string;
    bill_number: string | null;
    customer_id: string | null;
    period_start: string | null;
    period_end: string | null;
    status: string;
    approved: boolean;
    exported: boolean;
    total: string;
  }>(
    db,
    sql`select r.id::text as id, r.bill_number, c.id::text as customer_id,
               nullif(left(r.period_start::text, 10), '') as period_start,
               nullif(left(r.period_end::text, 10), '') as period_end,
               r.bill_status as status,
               (r.bill_status = 'Approved' and r.calc_status = 'Successful') as approved,
               coalesce(r.exported_to_integration, false) as exported,
               round(coalesce(nullif(r.total_price::text, '')::numeric, 0) * 100)::bigint::text as total
          from ${wmsTable(input.schemaName, 'billing_reports')} r
          left join core.customers c on c.org_id = ${input.orgId}::uuid and c.id = ${customerKey} and c.deleted_at is null
         where r.id::text = ${input.billId}${options.lock === 'share' ? sql` for share of r` : sql``}`,
  );
  if (!head || !head.period_end) return null;
  const lines = await queryRows<{
    id: string;
    operation_type: string | null;
    fee_name: string | null;
    price: string;
  }>(
    db,
    sql`select l.id::text as id, l.operation_type, l.fee_name,
               round(coalesce(nullif(l.adjusted_price::text, '')::numeric, nullif(l.total_price::text, '')::numeric, 0), 2)::text as price
          from ${wmsTable(input.schemaName, 'billing_report_lines')} l
         where l.report_id::text = ${input.billId} and not coalesce(l.is_detail, false)
         order by l.operation_type, l.fee_name, l.id`,
  );
  return {
    id: head.id,
    billNumber: head.bill_number,
    customerId: head.customer_id,
    periodStart: head.period_start,
    periodEnd: head.period_end,
    status: head.status,
    approved: Boolean(head.approved),
    exported: head.exported === true,
    totalCents: BigInt(head.total),
    lines: lines.map((line) => ({
      id: line.id,
      operationType: line.operation_type,
      feeName: line.fee_name,
      priceText: line.price,
    })),
  };
}

/** One approved bill in a list (Ledger's "From WMS" picker, its automatic drafts, its close check). */
export interface WmsBillListItem {
  readonly id: string;
  readonly billNumber: string | null;
  /** The name of the bill's client in `core.customers` of this org, or null when it is not one. */
  readonly clientName: string | null;
  /** `YYYY-MM-DD`. */
  readonly periodEnd: string;
  /** The bill total in cents, as text. */
  readonly totalCents: string;
  /** Exported to outside accounting from WMS (F-125): invoiced there. */
  readonly exported: boolean;
}

export interface ListApprovedWmsBillsInput {
  readonly schemaName: string;
  readonly orgId: string;
  /** Leave out the bills exported to accounting. */
  readonly withoutExported?: boolean;
  /** `YYYY-MM`: only the bills whose period ends in this month. */
  readonly periodMonth?: string;
  /**
   * The reader's own condition on each bill, handed the bill id as text (Ledger: "on no live invoice
   * of this org"). The reader builds it with the `sql` template on its own tables; this read never
   * names another app's tables.
   */
  readonly where?: (billId: SQL) => SQL;
  /** `period_end`: oldest first. `picker`: the bills not exported first, newest first in each. Bill number breaks ties. */
  readonly order: 'period_end' | 'picker';
  /** At most this many bills, 1 to 1000. */
  readonly limit: number;
}

const MONTH_RE = /^\d{4}-\d{2}$/;

/**
 * The approved bills (with a successful calculation) of the org's warehouse. Null when the schema
 * is not a warehouse schema or has no `billing_reports` table yet. Throws when a read fails. Read
 * only; the client is looked up in `core.customers` of the same org only.
 */
export async function listApprovedWmsBills(
  db: Executor,
  input: ListApprovedWmsBillsInput,
): Promise<WmsBillListItem[] | null> {
  if (!isWmsSchemaName(input.schemaName)) return null;
  const table = await queryFirst<{ ok: boolean }>(
    db,
    sql`select to_regclass(${`"${input.schemaName}"."billing_reports"`}) is not null as ok`,
  );
  if (!table?.ok) return null;
  if (!UUID_RE.test(input.orgId)) return [];
  if (input.periodMonth !== undefined && !MONTH_RE.test(input.periodMonth)) return [];
  const limit = Math.min(Math.max(Math.trunc(input.limit), 1), 1000);
  const exported = sql`coalesce(r.exported_to_integration, false)`;
  const filters: SQL[] = [sql`r.bill_status = 'Approved' and r.calc_status = 'Successful'`];
  if (input.withoutExported) filters.push(sql`not ${exported}`);
  if (input.periodMonth !== undefined) filters.push(sql`left(r.period_end::text, 7) = ${input.periodMonth}`);
  if (input.where) filters.push(input.where(sql`r.id::text`));
  const order =
    input.order === 'picker'
      ? sql`${exported}, r.period_end desc, r.bill_number`
      : sql`r.period_end, r.bill_number`;
  const rows = await queryRows<{
    id: string;
    bill_number: string | null;
    client: string | null;
    period_end: string;
    total: string;
    exported: boolean;
  }>(
    db,
    sql`select r.id::text as id, r.bill_number, c.name as client, left(r.period_end::text, 10) as period_end,
               round(coalesce(nullif(r.total_price::text, '')::numeric, 0) * 100)::bigint::text as total,
               ${exported} as exported
          from ${wmsTable(input.schemaName, 'billing_reports')} r
          left join core.customers c on c.org_id = ${input.orgId}::uuid and c.id = ${customerKey}
         where ${sql.join(filters, sql` and `)}
         order by ${order} limit ${limit}`,
  );
  return rows.map((row) => ({
    id: row.id,
    billNumber: row.bill_number,
    clientName: row.client,
    periodEnd: row.period_end,
    totalCents: row.total,
    exported: row.exported === true,
  }));
}
