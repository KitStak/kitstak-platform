/**
 * Overhead (docs/integration/OVERHEAD.md 4, 6) on the real database with the guard on:
 *   - the report's month equals the P&L lines for the company category accounts, net of credits;
 *   - a payroll run on Office salaries counts, floor wages (no category) do not;
 *   - sample entries are left out of the report, the feed and the bridge summary;
 *   - `feedForPulse` sends the posted payroll line as a company cost `ledger:journal-line:<id>`,
 *     and drops it once the run is reversed;
 *   - `getOverheadSummary` agrees with the report and hides amounts without `money:read`;
 *   - the CSV needs `export:run` and is logged.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { feedForPulse, getOverheadSummary, type BridgeExecutor } from '@kitstak/ledger-bridge';
import { dbGuardStatus } from '@/server/db/system';
import { db } from '@/server/db';
import { withOrg } from '@/server/db/scope';
import { ensureLedgerSetup } from '@/server/domain/setup';
import { checkDocImport, commitImport } from '@/server/domain/doc-import';
import { postManualEntry } from '@/server/domain/journal';
import { postEntry, reverseEntry } from '@/server/domain/posting';
import { profitAndLossWith } from '@/server/domain/financial-statements';
import { overheadCsv, overheadReport } from '@/server/domain/overhead-report';
import { isDomainError } from '@/server/errors';
import { todayInZone } from '@/lib/dates';
import type { DomainContext } from './_shared';
import { createTestOrg, databaseReady, TEST_DATABASE_URL, type TestOrg } from '@/test/db';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;
const today = todayInZone('UTC');
const month = today.slice(0, 7);
const B = (value: number) => BigInt(value);

async function failure(promise: Promise<unknown>): Promise<{ code: string } | null> {
  try {
    await promise;
    return null;
  } catch (error) {
    if (isDomainError(error)) return { code: error.code };
    throw error;
  }
}

describe.skipIf(!ready)('Overhead report, feed and bridge summary', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let approver: DomainContext;
  let pool: pg.Pool;
  let bridge: BridgeExecutor;
  const account: Record<string, string> = {};
  let payrollEntryId = '';

  beforeAll(async () => {
    org = await createTestOrg('overhead');
    owner = await org.member('owner', 'Overhead Owner');
    approver = await org.member('member', 'Overhead Approver');
    await ensureLedgerSetup(org.orgId);
    await org.query(`update ledger.settings set timezone = 'UTC' where org_id = $1`, [org.orgId]);
    await org.query('insert into ledger.member_roles (org_id, user_id, role) values ($1, $2, $3)', [
      org.orgId,
      approver.userId,
      'approver',
    ]);
    for (const row of await org.query<{ id: string; number: string }>(
      `select id, number from ledger.accounts where org_id = $1 and number in ('1000', '5000', '6000', '6400')`,
      [org.orgId],
    ))
      account[row.number] = row.id;
    pool = new pg.Pool({ connectionString: TEST_DATABASE_URL, max: 2 });
    bridge = drizzle(pool) as unknown as BridgeExecutor;

    // Rent 2,500.00 paid, then a 100.00 credit back on the same account: net 2,400.00.
    await postManualEntry(owner, {
      date: today,
      memo: 'Rent',
      lines: [
        { accountId: account['6000']!, debitCents: B(250000), creditCents: B(0), memo: 'December rent' },
        { accountId: account['1000']!, debitCents: B(0), creditCents: B(250000), memo: null },
      ],
    });
    await postManualEntry(owner, {
      date: today,
      memo: 'Rent credit',
      lines: [
        { accountId: account['1000']!, debitCents: B(10000), creditCents: B(0), memo: null },
        { accountId: account['6000']!, debitCents: B(0), creditCents: B(10000), memo: 'Landlord credit' },
      ],
    });
    // A payroll run: office salaries 5,000.00 (salaried staff) and floor wages 3,000.00 (no category).
    const payroll = `Pay run ref,Pay date,Account number,Debit,Credit,Memo\nOH-1,${today},6400,5000.00,,Office salaries\nOH-1,${today},5000,3000.00,,Floor wages\nOH-1,${today},1000,,8000.00,Net and taxes paid\n`;
    const check = await checkDocImport(owner, {
      stream: 'payroll_journal',
      fileName: 'payroll.csv',
      text: payroll,
    });
    expect(check.counts).toMatchObject({ create: 3, error: 0 });
    await commitImport(owner, check.batchId, { skipBadRows: false });
    const [entry] = await org.query<{ id: string }>(
      `select id from ledger.journal_entries where org_id = $1 and source_type = 'payroll'`,
      [org.orgId],
    );
    payrollEntryId = entry!.id;
  });

  afterAll(async () => {
    await pool?.end();
    await org?.destroy();
  });

  it('adds up each category for the month, the same as the P&L lines for those accounts', async () => {
    const report = await overheadReport(owner, {});
    expect(report.through).toBe(month);
    expect(report.months).toHaveLength(13);
    expect(report.months[0]).toBe(month);
    expect(report.categories.map((line) => line.key)).toEqual([
      'rent',
      'utilities',
      'equipment',
      'salaried_staff',
      'insurance',
      'other',
    ]);
    const cell = (key: string) => report.categories.find((line) => line.key === key)!.byMonth[0];
    expect(cell('rent')).toBe('240000');
    expect(cell('salaried_staff')).toBe('500000');
    expect(cell('utilities')).toBe('0');
    expect(report.total.byMonth[0]).toBe('740000');
    expect(report.total.totalCents).toBe('740000');
    // The month still running is not in the average.
    expect(report.averageMonths).not.toContain(month);
    expect(report.total.averageCents).toBe('0');

    const pnl = await profitAndLossWith(db, org.orgId, month, month);
    const pnlLine = (number: string) =>
      [...pnl.expenses.lines, ...pnl.costOfService.lines].find((line) => line.number === number)
        ?.amountCents ?? '0';
    const accountCell = (number: string) =>
      report.accounts.find((line) => line.number === number)?.byMonth[0];
    expect(accountCell('6000')).toBe(pnlLine('6000'));
    expect(accountCell('6400')).toBe(pnlLine('6400'));
    expect(BigInt(pnlLine('6000')) + BigInt(pnlLine('6400'))).toBe(BigInt(report.total.byMonth[0]!));
    // Floor wages are in the P&L but not overhead.
    expect(pnlLine('5000')).toBe('300000');
    expect(report.accounts.some((line) => line.number === '5000')).toBe(false);
  });

  it('sends the posted payroll line to Pulse as a company cost', async () => {
    const feed = (await feedForPulse(bridge, org.orgId, { from: today, to: today }))!;
    const payroll = feed.filter((row) => row.ref.startsWith('ledger:journal-line:'));
    expect(payroll).toHaveLength(1);
    expect(payroll[0]).toMatchObject({
      kind: 'cost',
      category: 'salaried_staff',
      scope: 'company',
      amountCents: '500000',
      entryDate: today,
      jobId: null,
      clientCustomerId: null,
      label: 'Office salaries',
    });
    const [line] = await org.query<{ id: string }>(
      `select l.id from ledger.journal_lines l join ledger.accounts a on a.id = l.account_id where l.entry_id = $1 and a.number = '6400'`,
      [payrollEntryId],
    );
    expect(payroll[0]!.ref).toBe(`ledger:journal-line:${line!.id}`);
    // The manual rent entry is not payroll: Pulse gets rent from bills.
    expect(feed.some((row) => row.category === 'rent')).toBe(false);
  });

  it('agrees with the report in the Portal summary, and hides amounts without money:read', async () => {
    const range = { from: `${month}-01`, to: today };
    const summary = await getOverheadSummary(bridge, { orgId: org.orgId, userId: owner.userId }, range);
    expect(summary).toMatchObject({
      available: true,
      moneyHidden: false,
      from: range.from,
      to: range.to,
      totalCents: 740000,
      path: '/reports/overhead',
    });
    if (!summary.available) throw new Error('unavailable');
    expect(summary.byCategory).toEqual([
      { category: 'rent', cents: 240000 },
      { category: 'utilities', cents: 0 },
      { category: 'equipment', cents: 0 },
      { category: 'salaried_staff', cents: 500000 },
      { category: 'insurance', cents: 0 },
      { category: 'other', cents: 0 },
    ]);
    const hidden = await getOverheadSummary(bridge, { orgId: org.orgId, userId: approver.userId }, range);
    expect(hidden).toMatchObject({ available: true, moneyHidden: true, totalCents: null });
    if (hidden.available) expect(hidden.byCategory.every((row) => row.cents === null)).toBe(true);
    expect(
      await getOverheadSummary(
        bridge,
        { orgId: org.orgId, userId: owner.userId },
        { from: today, to: '2000-01-01' },
      ),
    ).toMatchObject({ available: false });
    expect(
      await getOverheadSummary(
        bridge,
        { orgId: org.orgId, userId: owner.userId },
        { from: '2026-02-30', to: today },
      ),
    ).toMatchObject({ available: false });
    expect(
      await getOverheadSummary(bridge, { orgId: 'not-a-uuid', userId: owner.userId }, range),
    ).toMatchObject({ available: false });
  });

  it('leaves sample entries out of the report, the feed and the summary', async () => {
    await withOrg(org.orgId, () =>
      db.transaction((tx) =>
        postEntry(
          tx,
          owner,
          {
            sourceType: 'payroll',
            sourceId: null,
            entryDate: today,
            memo: 'Sample payroll',
            lines: [
              { account: { id: account['6400']! }, debit: B(99900), credit: B(0) },
              { account: { id: account['1000']! }, debit: B(0), credit: B(99900) },
            ],
          },
          { isSample: true },
        ),
      ),
    );
    const report = await overheadReport(owner, {});
    expect(report.total.byMonth[0]).toBe('740000');
    const feed = (await feedForPulse(bridge, org.orgId, { from: today, to: today }))!;
    expect(feed.filter((row) => row.ref.startsWith('ledger:journal-line:'))).toHaveLength(1);
    const summary = await getOverheadSummary(
      bridge,
      { orgId: org.orgId, userId: owner.userId },
      { from: today, to: today },
    );
    expect(summary).toMatchObject({ totalCents: 740000 });
    // The P&L still counts it (sample data is part of the books until cleared): the report does not.
    const pnl = await profitAndLossWith(db, org.orgId, month, month);
    expect(pnl.expenses.lines.find((line) => line.number === '6400')?.amountCents).toBe('599900');
  });

  it('drops a reversed payroll run from the feed', async () => {
    await withOrg(org.orgId, () =>
      db.transaction((tx) => reverseEntry(tx, owner, payrollEntryId, { date: today })),
    );
    const feed = (await feedForPulse(bridge, org.orgId, { from: today, to: today }))!;
    expect(feed.some((row) => row.ref.startsWith('ledger:journal-line:'))).toBe(false);
    const report = await overheadReport(owner, {});
    expect(report.categories.find((line) => line.key === 'salaried_staff')!.byMonth[0]).toBe('0');
  });

  it('needs money:read for the report and export:run for the CSV, which is logged', async () => {
    expect((await failure(overheadReport(approver, {})))?.code).toBe('FORBIDDEN');
    expect((await failure(overheadCsv(approver, {})))?.code).toBe('FORBIDDEN');
    expect((await failure(overheadReport(owner, { through: '2999-01' })))?.code).toBe('VALIDATION');
    const file = await overheadCsv(owner, { through: month });
    const [header, ...rows] = file.csv.trim().split(/\r?\n/);
    expect(header).toContain(month);
    expect(rows.some((row) => row.startsWith('category,Rent,'))).toBe(true);
    const logged = await org.query<{ n: number }>(
      `select count(*)::int as n from ledger.activity where org_id = $1 and verb = 'export.run' and meta ->> 'report' = 'overhead'`,
      [org.orgId],
    );
    expect(logged[0]!.n).toBe(1);
  });
});
