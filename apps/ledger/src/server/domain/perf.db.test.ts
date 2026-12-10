/**
 * The performance targets of docs/ledger/SPEC.md 14, measured on the load fixture (20,000 invoices,
 * 60,000 payments and 10,000 bills over 3 years, `src/server/db/seed/load-fixture.ts`):
 *   - Home and Invoices: under 400 ms server time (the reads each page makes, run as the page runs them);
 *   - aging as of any date: under 500 ms;
 *   - invoice send round trip before the email: under 800 ms;
 *   - a 5,000 line statement imported and suggested: under 10 seconds;
 *   - a month closed: under 10 seconds.
 *
 * Gated: it runs only with LEDGER_PERF=1 (the first run builds the fixture, a few minutes; later runs
 * reuse it). Each read is warmed once, then the median of 5 runs is checked. Numbers are printed and,
 * with LEDGER_PERF_REPORT=<file>, written as JSON.
 *   LEDGER_PERF=1 npx vitest run src/server/domain/perf.db.test.ts
 */
import { writeFileSync } from 'node:fs';
import pg from 'pg';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '@/server/db';
import { withOrg } from '@/server/db/scope';
import { dbGuardStatus } from '@/server/db/system';
import { ensureLoadFixture, type LoadFixture } from '@/server/db/seed/load-fixture';
import { canClaimLedger } from '@/server/domain/access';
import { agingReport } from '@/server/domain/aging-reads';
import { moneyHeadline, needsYou } from '@/server/domain/home';
import { billsHome } from '@/server/domain/payables-reads';
import { expensesHome } from '@/server/domain/expense-reads';
import { bankAccountView, bankHome } from '@/server/domain/bank-reads';
import {
  closeHome,
  closeMonth,
  closeMonthView,
  reopenMonth,
  saveAccrualReview,
  tickCloseStep,
} from '@/server/domain/close';
import { syncAttention } from '@/server/domain/sync-reads';
import { listInvoices } from '@/server/domain/invoice-reads';
import { createInvoiceDraft } from '@/server/domain/invoices';
import { sendInvoice } from '@/server/domain/invoice-posting';
import { ensureBankAccounts } from '@/server/domain/bank-core';
import { importStatement } from '@/server/domain/bank-import';
import { addDays, todayInZone } from '@/lib/dates';
import { addMonths } from '@/lib/calc/close';
import { databaseReady, TEST_DATABASE_URL } from '@/test/db';

const enabled = process.env.LEDGER_PERF === '1';
const ready = enabled && (await databaseReady()) && (await dbGuardStatus()).ready;

/** SPEC 14 targets, in milliseconds. */
const TARGET = { home: 400, invoices: 400, aging: 500, send: 800, statement: 10_000, close: 10_000 } as const;

/** The steps the close page lets a person tick (src/server/domain/close.ts). */
const TICKABLE: ReadonlySet<string> = new Set([
  'bank_matched',
  'wms_billed',
  'pulse_checks',
  'payroll_booked',
]);

const measured: Record<string, number> = {};
let fixture: LoadFixture;

async function median(runs: number, fn: () => Promise<unknown>): Promise<number> {
  await fn();
  const times: number[] = [];
  for (let n = 0; n < runs; n += 1) {
    const began = performance.now();
    await fn();
    times.push(performance.now() - began);
  }
  times.sort((a, b) => a - b);
  return Math.round(times[Math.floor(times.length / 2)]!);
}

async function once(fn: () => Promise<unknown>): Promise<number> {
  const began = performance.now();
  await fn();
  return Math.round(performance.now() - began);
}

/** Removes every imported statement line of the fixture (owner login, test setup only). */
async function clearStatements(orgId: string): Promise<void> {
  const owner = new pg.Client({ connectionString: TEST_DATABASE_URL });
  await owner.connect();
  try {
    await owner.query('delete from ledger.bank_matches where org_id = $1', [orgId]);
    await owner.query('delete from ledger.bank_lines where org_id = $1', [orgId]);
    await owner.query('delete from ledger.bank_imports where org_id = $1', [orgId]);
  } finally {
    await owner.end();
  }
}

function record(name: string, ms: number, target: number): void {
  measured[name] = ms;
  process.stdout.write(`perf: ${name} ${ms} ms (target under ${target} ms)\n`);
}

describe.skipIf(!ready)('performance on the load fixture (SPEC 14)', () => {
  beforeAll(async () => {
    fixture = await ensureLoadFixture({ log: (line) => process.stdout.write(`${line}\n`) });
    measured.fixtureInvoices = fixture.counts.invoices;
    measured.fixturePayments = fixture.counts.payments;
    measured.fixtureBills = fixture.counts.bills;
  }, 3_600_000);

  afterAll(() => {
    if (process.env.LEDGER_PERF_REPORT)
      writeFileSync(
        process.env.LEDGER_PERF_REPORT,
        `${JSON.stringify({ at: new Date().toISOString(), measured }, null, 2)}\n`,
      );
  });

  it('holds the SPEC 14 load: 20,000 invoices, 60,000 payments, 10,000 bills', () => {
    expect(fixture.counts.invoices).toBeGreaterThanOrEqual(20_000);
    expect(fixture.counts.payments).toBeGreaterThanOrEqual(60_000);
    expect(fixture.counts.bills).toBeGreaterThanOrEqual(10_000);
  });

  it('Home reads in under 400 ms', async () => {
    const ctx = fixture.ctx;
    const ms = await median(5, () =>
      Promise.all([
        moneyHeadline(ctx),
        canClaimLedger(ctx),
        agingReport(ctx),
        needsYou(ctx),
        billsHome(ctx),
        expensesHome(ctx),
        bankHome(ctx),
        closeHome(ctx, true),
        syncAttention(ctx),
      ]),
    );
    record('home', ms, TARGET.home);
    expect(ms).toBeLessThan(TARGET.home);
  }, 120_000);

  it('Invoices reads in under 400 ms (open and all tabs)', async () => {
    const ctx = fixture.ctx;
    const open = await median(5, () => listInvoices(ctx, { tab: 'open' }));
    const all = await median(5, () => listInvoices(ctx, { tab: 'all' }));
    record('invoices open', open, TARGET.invoices);
    record('invoices all', all, TARGET.invoices);
    expect(Math.max(open, all)).toBeLessThan(TARGET.invoices);
  }, 120_000);

  it('aging as of any date reads in under 500 ms', async () => {
    const today = todayInZone('UTC');
    for (const [label, asOf] of [
      ['today', today],
      ['90 days ago', addDays(today, -90)],
      ['1 year ago', addDays(today, -365)],
      ['2 years ago', addDays(today, -730)],
    ] as const) {
      const ms = await median(5, () => agingReport(fixture.ctx, asOf));
      record(`aging as of ${label}`, ms, TARGET.aging);
      expect(ms).toBeLessThan(TARGET.aging);
    }
  }, 120_000);

  it('sends an invoice (mark as sent, no email) in under 800 ms', async () => {
    const ctx = fixture.ctx;
    const today = todayInZone('UTC');
    const [customer] = (
      await withOrg(ctx.orgId, () =>
        db.execute<{ id: string }>(
          sql`select id from core.customers where org_id = ${ctx.orgId}::uuid order by code limit 1`,
        ),
      )
    ).rows;
    const [account] = (
      await withOrg(ctx.orgId, () =>
        db.execute<{ id: string }>(
          sql`select id from ledger.accounts where org_id = ${ctx.orgId}::uuid and type = 'revenue' and system_key is null order by number limit 1`,
        ),
      )
    ).rows;
    const times: number[] = [];
    for (let n = 0; n < 5; n += 1) {
      const id = await createInvoiceDraft(ctx, 'invoice', {
        customerId: customer!.id,
        issueDate: today,
        termsId: null,
        dueDate: addDays(today, 30),
        poNumber: null,
        memo: null,
        internalNote: null,
        lines: [
          {
            itemId: null,
            description: 'Pallet storage',
            quantity: '40',
            unitPrice: '18.00',
            accountId: account!.id,
            taxRateId: null,
            serviceDate: null,
          },
        ],
      });
      times.push(await once(() => sendInvoice(ctx, id, { email: false })));
    }
    times.sort((a, b) => a - b);
    const ms = times[2]!;
    record('invoice send', ms, TARGET.send);
    expect(ms).toBeLessThan(TARGET.send);
  }, 120_000);

  it('imports a 5,000 line statement and suggests matches in under 10 seconds', async () => {
    const ctx = fixture.ctx;
    await ensureBankAccounts(db, ctx);
    const [bank] = (
      await withOrg(ctx.orgId, () =>
        db.execute<{ id: string }>(
          sql`select id from ledger.bank_accounts where org_id = ${ctx.orgId}::uuid and kind = 'bank' and archived_at is null order by created_at limit 1`,
        ),
      )
    ).rows;
    // A second run starts from an empty account again.
    await clearStatements(ctx.orgId);
    // Deposits that look like the newest payments (so suggestions have real work), then everyday lines.
    const recent = (
      await withOrg(ctx.orgId, () =>
        db.execute<{ day: string; cents: string }>(
          sql`select received_on::text as day, amount_cents::text as cents from ledger.payments where org_id = ${ctx.orgId}::uuid order by received_on desc limit 2500`,
        ),
      )
    ).rows;
    const today = todayInZone('UTC');
    const money = (c: bigint) =>
      `${c < BigInt(0) ? '-' : ''}${(c < BigInt(0) ? -c : c) / BigInt(100)}.${((c < BigInt(0) ? -c : c) % BigInt(100)).toString().padStart(2, '0')}`;
    const lines = ['Date,Description,Amount'];
    for (const [n, row] of recent.entries())
      lines.push(`${addDays(row.day, 1)},ACH DEPOSIT ${n + 1},${money(BigInt(row.cents))}`);
    for (let n = lines.length - 1; n < 5_000; n += 1)
      lines.push(
        `${addDays(today, -(n % 150))},CARD PURCHASE ${n + 1},-${12 + (n % 300)}.${String(n % 100).padStart(2, '0')}`,
      );
    expect(lines.length - 1).toBe(5_000);
    const ms = await once(async () => {
      const result = await importStatement(ctx, {
        bankAccountId: bank!.id,
        fileName: 'perf-statement.csv',
        text: lines.join('\n'),
      });
      expect(result.newCount).toBe(5_000);
      const view = await bankAccountView(ctx, bank!.id, { view: 'to_match' });
      expect(view.lines.length).toBeGreaterThan(0);
    });
    record('statement 5,000 lines imported and suggested', ms, TARGET.statement);
    expect(ms).toBeLessThan(TARGET.statement);
  }, 300_000);

  it('closes a month in under 10 seconds (then reopens it, so the fixture stays as it was)', async () => {
    const ctx = fixture.ctx;
    // The statement test leaves 5,000 lines to match; the fixture's books have no statements of their own.
    await clearStatements(ctx.orgId);
    const first = addMonths(addDays(todayInZone('UTC'), -365 * 3).slice(0, 7), 0);
    const view = await closeMonthView(ctx, first);
    const month = view.state === 'next' ? first : (view.next ?? first);
    const target = month === first ? view : await closeMonthView(ctx, month);
    for (const step of target.steps) {
      if (step.status === 'na' || step.ticked) continue;
      if (step.key === 'accrual')
        await saveAccrualReview(ctx, month, {
          rows: [],
          note: 'Nothing earned and not billed (load fixture).',
        });
      // A warning on a step that takes a tick is what a person ticks on the close page (an account with no statement, no WMS or Pulse data).
      else if (step.status === 'warning' && TICKABLE.has(step.key))
        await tickCloseStep(ctx, month, step.key, true);
    }
    const ms = await once(() => closeMonth(ctx, month));
    record(`close ${month}`, ms, TARGET.close);
    await reopenMonth(ctx, month, 'Performance test: reopened so the load fixture stays as it was.');
    expect(ms).toBeLessThan(TARGET.close);
  }, 300_000);
});
