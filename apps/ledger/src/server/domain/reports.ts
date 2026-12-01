/**
 * Reports (docs/ledger/SPEC.md 4.13). Phase 2: the trial balance. Every account with entries
 * through the as of date shows its balance on its side: what went in minus what went out, as a
 * debit or a credit. The two columns always add up to the same total, to the cent.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { invalid } from '@/server/errors';
import { isIsoDate } from '@/lib/dates';
import type { AccountType } from '@/lib/ledger-enums';
import { requireRight } from './access';
import { exportFileName, toCsv } from '@/lib/csv';
import { logActivity } from './activity';
import { orgToday } from './invoices';
import type { DomainContext } from './_shared';

export interface TrialBalanceRow {
  readonly accountId: string;
  readonly number: string;
  readonly name: string;
  readonly type: AccountType;
  readonly debitCents: string;
  readonly creditCents: string;
}

export interface TrialBalance {
  readonly asOf: string;
  readonly rows: readonly TrialBalanceRow[];
  readonly totalDebitCents: string;
  readonly totalCreditCents: string;
  readonly balanced: boolean;
}

export const trialBalance = scoped(async function trialBalance(ctx: DomainContext, asOf?: string | null): Promise<TrialBalance> {
  await requireRight(ctx, 'money:read');
  const date = asOf ?? (await orgToday(ctx));
  if (!isIsoDate(date)) throw invalid('Pick the as of date again.', { asOf: 'Not a date.' });
  const result = await db.execute<{ id: string; number: string; name: string; type: AccountType; debit: string; credit: string }>(
    sql`select a.id, a.number, a.name, a.type, sum(l.debit_cents)::text as debit, sum(l.credit_cents)::text as credit
          from ledger.journal_lines l join ledger.accounts a on a.org_id = l.org_id and a.id = l.account_id
         where l.org_id = ${ctx.orgId}::uuid and l.entry_date <= ${date}::date
         group by a.id, a.number, a.name, a.type
        having sum(l.debit_cents) <> sum(l.credit_cents)
         order by a.number`,
  );
  let debit = BigInt(0);
  let credit = BigInt(0);
  const rows = result.rows.map((row): TrialBalanceRow => {
    const net = BigInt(row.debit) - BigInt(row.credit);
    const d = net > BigInt(0) ? net : BigInt(0);
    const c = net < BigInt(0) ? -net : BigInt(0);
    debit += d;
    credit += c;
    return { accountId: row.id, number: row.number, name: row.name, type: row.type, debitCents: d.toString(), creditCents: c.toString() };
  });
  return { asOf: date, rows, totalDebitCents: debit.toString(), totalCreditCents: credit.toString(), balanced: debit === credit };
});

const dollars = (cents: string): string => {
  const value = BigInt(cents);
  if (value === BigInt(0)) return '';
  return `${(value / BigInt(100)).toString()}.${(value % BigInt(100)).toString().padStart(2, '0')}`;
};

/** The trial balance as CSV (export:run), logged as `export.run`. */
export const trialBalanceCsv = scoped(async function trialBalanceCsv(ctx: DomainContext, asOf?: string | null): Promise<{ readonly fileName: string; readonly csv: string }> {
  await requireRight(ctx, 'export:run');
  const report = await trialBalance(ctx, asOf);
  const csv = toCsv(
    ['account_number', 'account_name', 'type', 'debit', 'credit'],
    [...report.rows.map((row) => [row.number, row.name, row.type, dollars(row.debitCents), dollars(row.creditCents)]), ['', 'Total', '', dollars(report.totalDebitCents), dollars(report.totalCreditCents)]],
  );
  await db.transaction((tx) => logActivity(tx, ctx, { verb: 'export.run', entityType: 'report', meta: { report: 'trial-balance', asOf: report.asOf } }));
  return { fileName: exportFileName('trial-balance', ctx.orgSlug, null, report.asOf), csv };
});
