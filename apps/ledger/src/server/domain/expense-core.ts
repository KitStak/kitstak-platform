/**
 * Shared steps of expenses (docs/ledger/SPEC.md 4.8): lock an expense, the expense settings, who can
 * approve expenses, and whose expenses a reader may see. Every step runs inside the caller's
 * transaction or read; rights are the caller's job.
 *
 * Who sees what (3.2, 3.3): with `ap:read` every expense; an approver (`expense:approve` without
 * `ap:read`) their own and the ones sent to them; a submitter only their own.
 */
import 'server-only';
import { sql, type SQL } from 'drizzle-orm';
import { listLedgerAccess, type BridgeExecutor } from '@kitstak/ledger-bridge';
import type { LedgerAccess } from '@kitstak/ledger-bridge/types';
import { db, type Transaction } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { notFound } from '@/server/errors';
import type { ExpenseKind, ExpenseStatus } from '@/lib/ledger-enums';
import { mayLedger, ledgerAccessFor } from './access';
import { isUuid, type DomainContext } from './_shared';

export interface ExpenseHead {
  readonly id: string;
  readonly number: string | null;
  readonly kind: ExpenseKind;
  readonly status: ExpenseStatus;
  readonly spentOn: string;
  readonly submittedBy: string | null;
  readonly submittedByName: string | null;
  readonly paidFromAccountId: string | null;
  readonly merchant: string | null;
  readonly amountCents: bigint;
  readonly approverId: string | null;
  readonly reimbursementPaymentId: string | null;
  readonly lastEntryId: string | null;
  readonly version: number;
}

type HeadRow = {
  id: string;
  number: string | null;
  kind: ExpenseKind;
  status: ExpenseStatus;
  spent_on: string;
  submitted_by: string | null;
  submitted_by_name: string | null;
  paid_from_account_id: string | null;
  merchant: string | null;
  amount: string;
  approver_id: string | null;
  reimbursement_payment_id: string | null;
  last_entry_id: string | null;
  version: number;
};

const toHead = (row: HeadRow): ExpenseHead => ({
  id: row.id,
  number: row.number,
  kind: row.kind,
  status: row.status,
  spentOn: row.spent_on,
  submittedBy: row.submitted_by,
  submittedByName: row.submitted_by_name,
  paidFromAccountId: row.paid_from_account_id,
  merchant: row.merchant,
  amountCents: BigInt(row.amount),
  approverId: row.approver_id,
  reimbursementPaymentId: row.reimbursement_payment_id,
  lastEntryId: row.last_entry_id,
  version: row.version,
});

/** Locks one live expense for update and returns its head. Unknown ids are "not found". */
export const lockExpense = scoped(async function lockExpense(
  tx: Transaction,
  ctx: DomainContext,
  id: string,
): Promise<ExpenseHead> {
  if (!isUuid(id)) throw notFound('That expense');
  const result = await tx.execute<HeadRow>(
    sql`select x.id, x.number, x.kind, x.status, x.spent_on::text, x.submitted_by, u.name as submitted_by_name, x.paid_from_account_id, x.merchant,
               x.amount_cents::text as amount, x.approver_id, x.reimbursement_payment_id, x.last_entry_id, x.version
          from ledger.expenses x left join core."user" u on u.id = x.submitted_by
         where x.org_id = ${ctx.orgId}::uuid and x.id = ${id}::uuid and x.deleted_at is null
           for update of x`,
  );
  const row = result.rows[0];
  if (!row) throw notFound('That expense');
  return toHead(row);
}, 1);

/** Locks several expenses in id order, so two writers never wait on each other. */
export const lockExpenses = scoped(async function lockExpenses(
  tx: Transaction,
  ctx: DomainContext,
  ids: readonly string[],
): Promise<Map<string, ExpenseHead>> {
  const out = new Map<string, ExpenseHead>();
  for (const id of [...new Set(ids)].sort()) out.set(id, await lockExpense(tx, ctx, id));
  return out;
}, 1);

export interface ExpenseSettings {
  readonly separateApproval: boolean;
  readonly receiptLimitCents: bigint;
}

export const expenseSettings = scoped(async function expenseSettings(
  executor: Transaction | typeof db,
  ctx: DomainContext,
): Promise<ExpenseSettings> {
  const result = await executor.execute<{ separate: boolean; receipt: string }>(
    sql`select separate_approval as separate, receipt_required_above_cents::text as receipt from ledger.settings where org_id = ${ctx.orgId}::uuid`,
  );
  const row = result.rows[0];
  return { separateApproval: row?.separate ?? true, receiptLimitCents: BigInt(row?.receipt ?? '2500') };
}, 1);

/** The people who can approve expenses, for the approver picker (names only). */
export const expenseApproverOptions = scoped(async function expenseApproverOptions(
  ctx: DomainContext,
): Promise<readonly { readonly userId: string; readonly name: string }[]> {
  const members = await listLedgerAccess(db as unknown as BridgeExecutor, ctx.orgId);
  const ids = members
    .filter((member) =>
      mayLedger({ orgId: ctx.orgId, userId: member.userId }, member.access, 'expense:approve'),
    )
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

/** How many people can approve expenses now (the separate approval rule). */
export const expenseApproverCount = scoped(async function expenseApproverCount(
  ctx: DomainContext,
): Promise<number> {
  const members = await listLedgerAccess(db as unknown as BridgeExecutor, ctx.orgId);
  return members.filter((member) =>
    mayLedger({ orgId: ctx.orgId, userId: member.userId }, member.access, 'expense:approve'),
  ).length;
});

export type ExpenseReach = 'all' | 'queue' | 'own';

/** How far a reader sees: everything (`ap:read`), their own plus the ones sent to them, or only their own. Null: no expense right at all. */
export const expenseReachOf = scoped(function expenseReachOf(
  ctx: DomainContext,
  access: LedgerAccess,
): ExpenseReach | null {
  if (mayLedger(ctx, access, 'ap:read')) return 'all';
  if (mayLedger(ctx, access, 'expense:approve')) return 'queue';
  if (mayLedger(ctx, access, 'expense:submit')) return 'own';
  return null;
});

/** The SQL filter (on alias `x`) for the expenses this reader may see. */
export function reachWhere(reach: ExpenseReach, me: string | null): SQL {
  if (reach === 'all') return sql`true`;
  if (!me) return sql`false`;
  if (reach === 'queue')
    return sql`(x.submitted_by = ${me}::uuid or (x.approver_id = ${me}::uuid and x.status <> 'draft'))`;
  return sql`x.submitted_by = ${me}::uuid`;
}

/** The reader's reach and access together. */
export const expenseReach = scoped(async function expenseReach(
  ctx: DomainContext,
): Promise<{ readonly reach: ExpenseReach | null; readonly access: LedgerAccess }> {
  const access = await ledgerAccessFor(ctx);
  return { reach: expenseReachOf(ctx, access), access };
});

/** May this reader see this one expense? Used by the files and every action that names an expense. */
export function canSeeExpense(
  reach: ExpenseReach | null,
  head: Pick<ExpenseHead, 'submittedBy' | 'approverId' | 'status'>,
  userId: string | null,
): boolean {
  if (reach === 'all') return true;
  if (!reach || !userId) return false;
  if (head.submittedBy === userId) return true;
  return reach === 'queue' && head.approverId === userId && head.status !== 'draft';
}
