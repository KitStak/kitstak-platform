/**
 * Shared steps of bills (docs/ledger/SPEC.md 4.7): lock a bill, refresh its stored amounts from the
 * rows behind them, read the facts the approve vs pay rule needs, and the bill settings. Every step
 * runs inside the caller's transaction; rights are the caller's job.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { listLedgerAccess, type BridgeExecutor } from '@kitstak/ledger-bridge';
import { db, type Transaction } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { notFound } from '@/server/errors';
import type { BillStatus } from '@/lib/ledger-enums';
import type { BillKind } from '@/lib/calc/bills';
import { isUuid, type DomainContext } from './_shared';
import { mayLedger } from './access';

export interface BillHead {
  readonly id: string;
  readonly kind: BillKind;
  readonly number: string | null;
  readonly status: BillStatus;
  readonly vendorId: string;
  readonly vendorName: string;
  readonly vendorRef: string | null;
  readonly billDate: string;
  readonly dueDate: string | null;
  readonly payOn: string | null;
  readonly totalCents: bigint;
  readonly paidCents: bigint;
  readonly creditedCents: bigint;
  readonly balanceCents: bigint;
  readonly approverId: string | null;
  readonly approvalRequestedAt: Date | null;
  readonly approvedBy: string | null;
  readonly createdBy: string | null;
  readonly lastEntryId: string | null;
  readonly version: number;
}

type HeadRow = {
  id: string;
  kind: BillKind;
  number: string | null;
  status: BillStatus;
  vendor_id: string;
  vendor_name: string;
  vendor_ref: string | null;
  bill_date: string;
  due_date: string | null;
  pay_on: string | null;
  total: string;
  paid: string;
  credited: string;
  balance: string;
  approver_id: string | null;
  approval_requested_at: string | null;
  approved_by: string | null;
  created_by: string | null;
  last_entry_id: string | null;
  version: number;
};

const toHead = (row: HeadRow): BillHead => ({
  id: row.id,
  kind: row.kind,
  number: row.number,
  status: row.status,
  vendorId: row.vendor_id,
  vendorName: row.vendor_name,
  vendorRef: row.vendor_ref,
  billDate: row.bill_date,
  dueDate: row.due_date,
  payOn: row.pay_on,
  totalCents: BigInt(row.total),
  paidCents: BigInt(row.paid),
  creditedCents: BigInt(row.credited),
  balanceCents: BigInt(row.balance),
  approverId: row.approver_id,
  approvalRequestedAt: row.approval_requested_at ? new Date(row.approval_requested_at) : null,
  approvedBy: row.approved_by,
  createdBy: row.created_by,
  lastEntryId: row.last_entry_id,
  version: row.version,
});

/** Locks one live bill for update and returns its head. Unknown ids are "not found". */
export const lockBill = scoped(async function lockBill(
  tx: Transaction,
  ctx: DomainContext,
  id: string,
): Promise<BillHead> {
  if (!isUuid(id)) throw notFound('That bill');
  const result = await tx.execute<HeadRow>(
    sql`select b.id, b.kind, b.number, b.status, b.vendor_id, coalesce(b.vendor_name, v.name) as vendor_name, b.vendor_ref, b.bill_date::text, b.due_date::text, b.pay_on::text,
               b.total_cents::text as total, b.paid_cents::text as paid, b.credited_cents::text as credited, b.balance_cents::text as balance,
               b.approver_id, b.approval_requested_at::text, b.approved_by, b.created_by, b.last_entry_id, b.version
          from ledger.bills b join core.vendors v on v.id = b.vendor_id
         where b.org_id = ${ctx.orgId}::uuid and b.id = ${id}::uuid and b.deleted_at is null
           for update of b`,
  );
  const row = result.rows[0];
  if (!row) throw notFound('That bill');
  return toHead(row);
}, 1);

/** Locks several bills in id order, so two writers never wait on each other. */
export const lockBills = scoped(async function lockBills(
  tx: Transaction,
  ctx: DomainContext,
  ids: readonly string[],
): Promise<Map<string, BillHead>> {
  const out = new Map<string, BillHead>();
  for (const id of [...new Set(ids)].sort()) out.set(id, await lockBill(tx, ctx, id));
  return out;
}, 1);

/**
 * Recomputes `paid_cents`, `credited_cents`, `balance_cents` and the status of one posted bill or
 * vendor credit from its live applications. A bill's `paid_cents` are its payments and its
 * `credited_cents` the vendor credits applied to it; a vendor credit's `paid_cents` are what was
 * applied from it to bills. Drafts and voids are left alone.
 */
export const refreshBill = scoped(async function refreshBill(
  tx: Transaction,
  ctx: DomainContext,
  billId: string,
): Promise<void> {
  await tx.execute(
    sql`with sums as (
          select
            case when b.kind = 'bill'
              then coalesce((select sum(a.amount_cents) from ledger.bill_payment_applications a where a.org_id = b.org_id and a.bill_id = b.id and a.bill_payment_id is not null and a.removed_at is null), 0)
              else coalesce((select sum(a.amount_cents) from ledger.bill_payment_applications a where a.org_id = b.org_id and a.vendor_credit_id = b.id and a.removed_at is null), 0)
            end as paid,
            case when b.kind = 'bill'
              then coalesce((select sum(a.amount_cents) from ledger.bill_payment_applications a where a.org_id = b.org_id and a.bill_id = b.id and a.vendor_credit_id is not null and a.removed_at is null), 0)
              else 0
            end as credited
            from ledger.bills b where b.org_id = ${ctx.orgId}::uuid and b.id = ${billId}::uuid
        )
        update ledger.bills b
           set paid_cents = sums.paid, credited_cents = sums.credited,
               balance_cents = b.total_cents - sums.paid - sums.credited,
               status = case when b.total_cents - sums.paid - sums.credited <= 0 then 'paid'
                             when b.pay_on is not null and b.kind = 'bill' then 'scheduled'
                             else 'approved' end,
               version = version + 1, updated_at = now()
          from sums
         where b.org_id = ${ctx.orgId}::uuid and b.id = ${billId}::uuid and b.status not in ('draft', 'void')`,
  );
}, 1);

/** How many people in the workspace can approve bills now (the approve vs pay rule, SPEC 3.3). */
export const approverCount = scoped(async function approverCount(ctx: DomainContext): Promise<number> {
  const members = await listLedgerAccess(db as unknown as BridgeExecutor, ctx.orgId);
  return members.filter((member) =>
    mayLedger({ orgId: ctx.orgId, userId: member.userId }, member.access, 'bill:approve'),
  ).length;
});

/** The people who can approve bills, for the approver picker. */
export const approverOptions = scoped(async function approverOptions(
  ctx: DomainContext,
): Promise<readonly { readonly userId: string; readonly name: string }[]> {
  const members = await listLedgerAccess(db as unknown as BridgeExecutor, ctx.orgId);
  const ids = members
    .filter((member) => mayLedger({ orgId: ctx.orgId, userId: member.userId }, member.access, 'bill:approve'))
    .map((member) => member.userId);
  if (ids.length === 0) return [];
  const result = await db.execute<{ id: string; name: string }>(
    sql`select id, name from core."user" where id in (${sql.join(
      ids.map((id) => sql`${id}::uuid`),
      sql`, `,
    )}) order by lower(name)`,
  );
  return result.rows.map((row) => ({ userId: row.id, name: row.name }));
});

export interface BillSettings {
  readonly separateApproval: boolean;
  readonly autoApproveBelowCents: bigint | null;
  readonly priceToleranceBp: number;
  readonly agencyHoursTolerance: string;
}

export const billSettings = scoped(async function billSettings(
  executor: Transaction | typeof db,
  ctx: DomainContext,
): Promise<BillSettings> {
  const result = await executor.execute<{
    separate: boolean;
    auto: string | null;
    tolerance: number;
    agency: string;
  }>(
    sql`select separate_approval as separate, auto_approve_below_cents::text as auto, price_tolerance_bp as tolerance, agency_hours_tolerance::text as agency from ledger.settings where org_id = ${ctx.orgId}::uuid`,
  );
  const row = result.rows[0];
  return {
    separateApproval: row?.separate ?? true,
    autoApproveBelowCents: row?.auto ? BigInt(row.auto) : null,
    priceToleranceBp: row?.tolerance ?? 200,
    agencyHoursTolerance: row?.agency ?? '0.50',
  };
}, 1);

/** Ledger's balance of a bank or card account as of a date, normal side positive (a card owes, a bank holds). */
export const accountBalanceAsOf = scoped(async function accountBalanceAsOf(
  executor: Transaction | typeof db,
  ctx: DomainContext,
  accountId: string,
  asOf: string,
): Promise<bigint> {
  const result = await executor.execute<{ net: string; type: string }>(
    sql`select coalesce((select sum(l.debit_cents - l.credit_cents) from ledger.journal_lines l where l.org_id = a.org_id and l.account_id = a.id and l.entry_date <= ${asOf}::date), 0)::text as net, a.type
          from ledger.accounts a where a.org_id = ${ctx.orgId}::uuid and a.id = ${accountId}::uuid`,
  );
  const row = result.rows[0];
  if (!row) return BigInt(0);
  return row.type === 'asset' ? BigInt(row.net) : -BigInt(row.net);
}, 1);
