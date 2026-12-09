/**
 * Reports (docs/ledger/SPEC.md 4.13). Phase 2: the trial balance. Every account with entries
 * through the as of date shows its balance on its side: what went in minus what went out, as a
 * debit or a credit. The two columns always add up to the same total, to the cent.
 */
import 'server-only';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { invalid } from '@/server/errors';
import { isIsoDate } from '@/lib/dates';
import { trialBalanceWith, type TrialBalance } from './financial-statements';
import { requireRight } from './access';
import { exportFileName, toCsv } from '@/lib/csv';
import { logActivity } from './activity';
import { orgToday } from './invoices';
import type { DomainContext } from './_shared';

export type { TrialBalance, TrialBalanceRow } from './financial-statements';

export const trialBalance = scoped(async function trialBalance(
  ctx: DomainContext,
  asOf?: string | null,
): Promise<TrialBalance> {
  await requireRight(ctx, 'money:read');
  const date = asOf ?? (await orgToday(ctx));
  if (!isIsoDate(date)) throw invalid('Pick the as of date again.', { asOf: 'Not a date.' });
  return trialBalanceWith(db, ctx.orgId, date);
});

const dollars = (cents: string): string => {
  const value = BigInt(cents);
  if (value === BigInt(0)) return '';
  return `${(value / BigInt(100)).toString()}.${(value % BigInt(100)).toString().padStart(2, '0')}`;
};

/** The trial balance as CSV (export:run), logged as `export.run`. */
export const trialBalanceCsv = scoped(async function trialBalanceCsv(
  ctx: DomainContext,
  asOf?: string | null,
): Promise<{ readonly fileName: string; readonly csv: string }> {
  await requireRight(ctx, 'export:run');
  const report = await trialBalance(ctx, asOf);
  const csv = toCsv(
    ['account_number', 'account_name', 'type', 'debit', 'credit'],
    [
      ...report.rows.map((row) => [
        row.number,
        row.name,
        row.type,
        dollars(row.debitCents),
        dollars(row.creditCents),
      ]),
      ['', 'Total', '', dollars(report.totalDebitCents), dollars(report.totalCreditCents)],
    ],
  );
  await db.transaction((tx) =>
    logActivity(tx, ctx, {
      verb: 'export.run',
      entityType: 'report',
      meta: { report: 'trial-balance', asOf: report.asOf },
    }),
  );
  return { fileName: exportFileName('trial-balance', ctx.orgSlug, null, report.asOf), csv };
});
