/**
 * The totals check (docs/ledger/SPEC.md 8.6): Ledger asks QuickBooks for its trial balance for the
 * month and compares each mapped account's movement with `account_month_totals`. Equal to the cent
 * passes the close step `sync_clear`; a difference lists the accounts and amounts, each linked to the
 * Journal for that account and month. Retained earnings is left out: QuickBooks works it out itself.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { conflict, invalid } from '@/server/errors';
import { isSyncError } from '@/server/sync/errors';
import type { AccountingProvider } from '@/server/sync/provider';
import { getProvider } from '@/server/sync/registry';
import { compareParity } from '@/server/sync/rules';
import { requireRight } from './access';
import { logActivity } from './activity';
import { loadConnection, openConnection, PROVIDER } from './sync-core';
import type { DomainContext } from './_shared';

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

export interface ParityLine {
  readonly remoteId: string;
  readonly remoteName: string;
  readonly ledgerAccounts: readonly { readonly id: string; readonly number: string; readonly name: string }[];
  readonly ledgerCents: string;
  readonly remoteCents: string;
  readonly differenceCents: string;
}

export interface ParityReport {
  readonly month: string;
  readonly matches: boolean;
  readonly compared: number;
  readonly checkedAt: string;
  readonly lines: readonly ParityLine[];
  readonly differences: readonly ParityLine[];
  readonly error: string | null;
}

const lastDay = (month: string): string => {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y!, m!, 0)).toISOString().slice(0, 10);
};

/** Runs the check for `month` (YYYY-MM) and saves it. */
export const checkParity = scoped(async function checkParity(
  ctx: DomainContext,
  month: string,
  provider: AccountingProvider = getProvider(PROVIDER),
): Promise<ParityReport> {
  await requireRight(ctx, 'period:close', 'sync:manage');
  if (!MONTH.test(month)) throw invalid('Pick a month.', { month: 'Pick a month.' });
  const connection = await loadConnection(db, ctx);
  if (!connection || connection.status === 'disconnected') throw conflict('Connect QuickBooks first.');
  if (!connection.mappedAt) throw conflict('Finish matching accounts first.');
  const from = `${month}-01`;
  const to = lastDay(month);
  const mappingRows = await db.execute<{
    local_id: string;
    remote_id: string;
    number: string;
    name: string;
    system_key: string | null;
  }>(
    sql`select o.local_id, o.remote_id, a.number, a.name, a.system_key from ledger.sync_objects o join ledger.accounts a on a.id = o.local_id and a.org_id = o.org_id
         where o.org_id = ${ctx.orgId}::uuid and o.provider = ${PROVIDER} and o.local_type = 'account' and o.remote_id is not null`,
  );
  const mapping = new Map(mappingRows.rows.map((row) => [row.local_id, row.remote_id]));
  const skip = new Set(
    mappingRows.rows.filter((row) => row.system_key === 'retained_earnings').map((row) => row.remote_id),
  );
  const ledger = await db.execute<{ account_id: string; net: string }>(
    sql`select account_id, (debit_cents - credit_cents)::text as net from ledger.account_month_totals where org_id = ${ctx.orgId}::uuid and period_month = ${from}::date`,
  );
  const fiscal = await db.execute<{ m: number }>(
    sql`select fiscal_year_start_month as m from ledger.settings where org_id = ${ctx.orgId}::uuid`,
  );
  let error: string | null = null;
  let remote: { id: string; name: string; netCents: bigint }[] = [];
  try {
    const conn = await openConnection(ctx, provider);
    remote = [
      ...(await provider.trialBalance(conn, from, to, { fiscalYearStartMonth: fiscal.rows[0]?.m ?? 1 }))
        .accounts,
    ];
  } catch (caught) {
    if (!isSyncError(caught)) throw caught;
    error = caught.message;
  }
  const result = compareParity({
    ledger: ledger.rows.map((row) => ({ accountId: row.account_id, netCents: BigInt(row.net) })),
    remote,
    mapping,
    skipRemoteIds: skip,
  });
  const names = new Map(
    mappingRows.rows.map((row) => [row.local_id, { id: row.local_id, number: row.number, name: row.name }]),
  );
  const toLine = (row: (typeof result.rows)[number]): ParityLine => ({
    remoteId: row.remoteId,
    remoteName: row.name,
    ledgerAccounts: row.ledgerAccountIds.map((id) => names.get(id)!).filter(Boolean),
    ledgerCents: row.ledgerCents.toString(),
    remoteCents: row.remoteCents.toString(),
    differenceCents: row.differenceCents.toString(),
  });
  const matches = error === null && result.matches;
  const saved = await db.transaction(async (tx) => {
    const inserted = await tx.execute<{ checked_at: string }>(
      sql`insert into ledger.sync_parity (org_id, provider, period_month, checked_by, matches, accounts, differences, error)
          values (${ctx.orgId}::uuid, ${PROVIDER}, ${from}::date, ${ctx.actorKind === 'user' ? ctx.userId : null}::uuid, ${matches}, ${result.compared}, ${JSON.stringify(result.differences.map(toLine))}::jsonb, ${error})
          returning checked_at::text`,
    );
    await logActivity(tx, ctx, {
      verb: 'sync.parity_checked',
      entityType: 'period',
      after: { month, matches, differences: result.differences.length, error },
    });
    return inserted.rows[0]!.checked_at;
  });
  return {
    month,
    matches,
    compared: result.compared,
    checkedAt: saved,
    lines: result.rows.map(toLine),
    differences: result.differences.map(toLine),
    error,
  };
});

export interface ParityState {
  readonly checkedAt: string;
  readonly matches: boolean;
  readonly differences: readonly ParityLine[];
  readonly error: string | null;
  /** Something was sent for the month after this check, so it needs checking again. */
  readonly stale: boolean;
}

/** The latest check of a month, and whether it is still current. */
export const latestParity = scoped(async function latestParity(
  ctx: DomainContext,
  month: string,
): Promise<ParityState | null> {
  const from = `${month}-01`;
  const found = await db.execute<{
    checked_at: string;
    matches: boolean;
    differences: ParityLine[];
    error: string | null;
    stale: boolean;
  }>(
    sql`select p.checked_at::text, p.matches, p.differences, p.error,
               exists (select 1 from ledger.sync_objects o where o.org_id = p.org_id and o.provider = p.provider and o.last_pushed_at > p.checked_at
                         and o.doc_date between ${from}::date and (${from}::date + interval '1 month' - interval '1 day')::date) as stale
          from ledger.sync_parity p where p.org_id = ${ctx.orgId}::uuid and p.provider = ${PROVIDER} and p.period_month = ${from}::date
         order by p.checked_at desc limit 1`,
  );
  const row = found.rows[0];
  return row
    ? {
        checkedAt: row.checked_at,
        matches: row.matches,
        differences: row.differences ?? [],
        error: row.error,
        stale: row.stale,
      }
    : null;
});
