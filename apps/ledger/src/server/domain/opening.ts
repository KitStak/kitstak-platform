/**
 * The opening (docs/ledger/SPEC.md 7.2): the date your books start in Ledger, what has come in for
 * it, and the finish that closes the opening month and every month before it for good (the Before
 * Ledger period of migration 0012). Opening balances, open invoices and open bills come in through
 * the document import (`doc-import.ts`), all dated the opening date.
 */
import 'server-only';
import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { db, type Executor } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { conflict, invalid } from '@/server/errors';
import { isIsoDate } from '@/lib/dates';
import { requireRight } from './access';
import { logActivity } from './activity';
import { actorUserId, type DomainContext } from './_shared';

export interface OpeningState {
  readonly openingDate: string | null;
  /** The month closed for good by the finish, or null before it. */
  readonly finishedMonth: string | null;
  readonly balancesPosted: boolean;
  readonly openInvoices: { readonly count: number; readonly totalCents: bigint };
  readonly openBills: { readonly count: number; readonly totalCents: bigint };
  readonly accounts: number;
  readonly customers: number;
  readonly vendors: number;
}

/** A stable id from text: the opening entry and each payroll run post once, however often the file comes in. */
export function stableId(text: string): string {
  const hex = createHash('sha256').update(text).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export const openingEntryId = (workspace: string): string => stableId(`ledger:opening:${workspace}`);

export const readOpening = scoped(async function readOpening(
  executor: Executor,
  ctx: DomainContext,
): Promise<OpeningState> {
  const result = await executor.execute<{
    opening_date: string | null;
    finished: string | null;
    balances: boolean;
    inv_count: number;
    inv_total: string;
    bill_count: number;
    bill_total: string;
    accounts: number;
    customers: number;
    vendors: number;
  }>(sql`select s.opening_date::text as opening_date,
                (select to_char(p.period_month, 'YYYY-MM-DD') from ledger.periods p where p.org_id = s.org_id and p.before_ledger) as finished,
                exists (select 1 from ledger.journal_entries e where e.org_id = s.org_id and e.source_type = 'opening' and e.source_id = ${openingEntryId(ctx.orgId)}::uuid) as balances,
                (select count(*)::int from ledger.invoices i where i.org_id = s.org_id and i.source = 'csv' and i.source_ref like 'open:%' and i.deleted_at is null) as inv_count,
                (select coalesce(sum(i.total_cents), 0)::text from ledger.invoices i where i.org_id = s.org_id and i.source = 'csv' and i.source_ref like 'open:%' and i.deleted_at is null) as inv_total,
                (select count(*)::int from ledger.bills b where b.org_id = s.org_id and b.source = 'csv' and b.source_ref like 'open:%' and b.deleted_at is null) as bill_count,
                (select coalesce(sum(b.total_cents), 0)::text from ledger.bills b where b.org_id = s.org_id and b.source = 'csv' and b.source_ref like 'open:%' and b.deleted_at is null) as bill_total,
                (select count(*)::int from ledger.accounts a where a.org_id = s.org_id and a.archived_at is null and a.system_key is null) as accounts,
                (select count(*)::int from core.customers c where c.org_id = s.org_id and c.deleted_at is null) as customers,
                (select count(*)::int from core.vendors v where v.org_id = s.org_id and v.deleted_at is null) as vendors
           from ledger.settings s where s.org_id = ${ctx.orgId}::uuid`);
  const row = result.rows[0];
  return {
    openingDate: row?.opening_date ?? null,
    finishedMonth: row?.finished ?? null,
    balancesPosted: row?.balances ?? false,
    openInvoices: { count: row?.inv_count ?? 0, totalCents: BigInt(row?.inv_total ?? '0') },
    openBills: { count: row?.bill_count ?? 0, totalCents: BigInt(row?.bill_total ?? '0') },
    accounts: row?.accounts ?? 0,
    customers: row?.customers ?? 0,
    vendors: row?.vendors ?? 0,
  };
}, 1);

export const getOpening = scoped(async function getOpening(ctx: DomainContext): Promise<OpeningState> {
  await requireRight(ctx, 'import:run');
  return readOpening(db, ctx);
});

/** Sets the opening date. Fixed once anything is dated on it, and for good after the finish. */
export const setOpeningDate = scoped(async function setOpeningDate(
  ctx: DomainContext,
  date: string,
): Promise<void> {
  await requireRight(ctx, 'settings:manage');
  if (!isIsoDate(date)) throw invalid('Pick the opening date.', { openingDate: 'Pick a date.' });
  await db.transaction(async (tx) => {
    const state = await readOpening(tx, ctx);
    if (state.finishedMonth) throw conflict('The opening is finished, so its date stays as it is.');
    if (state.openingDate === date) return;
    if (state.balancesPosted || state.openInvoices.count > 0 || state.openBills.count > 0) {
      throw conflict(
        'Opening balances, invoices or bills are already dated on the opening date, so it stays as it is.',
      );
    }
    await tx.execute(
      sql`update ledger.settings set opening_date = ${date}::date, updated_at = now() where org_id = ${ctx.orgId}::uuid`,
    );
    await logActivity(tx, ctx, {
      verb: 'opening.dated',
      entityType: 'settings',
      before: { openingDate: state.openingDate },
      after: { openingDate: date },
    });
  });
});

/**
 * Finishes the opening: the opening month becomes the Before Ledger month, closed for good with
 * every month before it. Nothing dated on or before the opening date changes after this.
 */
export const finishOpening = scoped(async function finishOpening(
  ctx: DomainContext,
): Promise<{ readonly month: string }> {
  await requireRight(ctx, 'period:close');
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`ledger:opening:${ctx.orgId}`}))`);
    const state = await readOpening(tx, ctx);
    if (state.finishedMonth) throw conflict('The opening is already finished.');
    if (!state.openingDate) throw invalid('Set the opening date first.');
    const later = await tx.execute<{ month: string }>(
      sql`select to_char(period_month, 'YYYY-MM') as month from ledger.periods where org_id = ${ctx.orgId}::uuid and status = 'closed' and period_month > date_trunc('month', ${state.openingDate}::date) limit 1`,
    );
    if (later.rows[0])
      throw conflict(`${later.rows[0].month} is already closed. Reopen it first, then finish the opening.`);
    const month = `${state.openingDate.slice(0, 7)}-01`;
    await tx.execute(
      sql`insert into ledger.periods (org_id, period_month, status, closed_at, closed_by, before_ledger)
          values (${ctx.orgId}::uuid, ${month}::date, 'closed', now(), ${actorUserId(ctx)}::uuid, true)
          on conflict (org_id, period_month) do update set status = 'closed', closed_at = now(), closed_by = excluded.closed_by, before_ledger = true, updated_at = now()`,
    );
    await logActivity(tx, ctx, {
      verb: 'opening.finished',
      entityType: 'period',
      after: {
        openingDate: state.openingDate,
        month,
        openInvoicesCents: state.openInvoices.totalCents.toString(),
        openBillsCents: state.openBills.totalCents.toString(),
      },
    });
    return { month };
  });
});
