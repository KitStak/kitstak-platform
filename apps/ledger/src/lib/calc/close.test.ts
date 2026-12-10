import { describe, expect, it } from 'vitest';
import { monthEnd, planAccrual, reversalDate } from './accrual';
import {
  addMonths,
  blockingEarlierMonth,
  latestClosed,
  monthState,
  monthsBetween,
  nextToClose,
  readiness,
  stepClear,
  type StepState,
} from './close';
import {
  buildBalanceSheet,
  buildProfitAndLoss,
  fiscalYearStart,
  priorPeriod,
  type AccountAmounts,
} from './statements';
import { accrualPosted, accrualReversed, assertBalanced } from '@/server/domain/posting-rules';

const B = (n: number | string) => BigInt(n);

describe('calc/accrual (SPEC 4.10)', () => {
  it('books the Apex example: earned 12,500.00, billed 9,000.00, accrual 3,500.00 on Oct 31, reversed Nov 1', () => {
    const plan = planAccrual([
      { customerId: 'apex', label: 'Apex Threads', earnedCents: B(1_250_000), billedCents: B(900_000) },
    ]);
    expect(plan.totalCents).toBe(B(350_000));
    expect(plan.lines[0]).toMatchObject({ gapCents: B(350_000), booked: true });
    expect(monthEnd('2026-10')).toBe('2026-10-31');
    expect(reversalDate('2026-10')).toBe('2026-11-01');
    const entry = accrualPosted({ id: 'a', monthEnd: monthEnd('2026-10'), totalCents: plan.totalCents });
    expect(entry.entryDate).toBe('2026-10-31');
    expect(entry.autoReverseOn).toBe('2026-11-01');
    assertBalanced(entry);
    expect(entry.lines).toEqual([
      expect.objectContaining({ account: { key: 'unbilled' }, debit: B(350_000) }),
      expect.objectContaining({ account: { key: 'accrued_revenue' }, credit: B(350_000) }),
    ]);
    const reversal = accrualReversed({ id: 'a', monthEnd: '2026-10-31', totalCents: plan.totalCents });
    expect(reversal.entryDate).toBe('2026-11-01');
    expect(reversal.lines).toEqual([
      expect.objectContaining({ account: { key: 'accrued_revenue' }, debit: B(350_000) }),
      expect.objectContaining({ account: { key: 'unbilled' }, credit: B(350_000) }),
    ]);
  });

  it('books positive gaps only and lists work billed ahead of the work', () => {
    const plan = planAccrual([
      { customerId: 'a', label: 'Apex', earnedCents: B(1_250_000), billedCents: B(900_000) },
      { customerId: 'b', label: 'Bluebird', earnedCents: B(100_000), billedCents: B(160_000) },
      { customerId: 'c', label: 'Even', earnedCents: B(50_000), billedCents: B(50_000) },
    ]);
    expect(plan.totalCents).toBe(B(350_000));
    expect(plan.billedAhead.map((line) => line.label)).toEqual(['Bluebird']);
    expect(plan.billedAheadCents).toBe(B(60_000));
    expect(plan.lines.filter((line) => line.booked)).toHaveLength(1);
    expect(planAccrual([]).totalCents).toBe(B(0));
  });

  it('reverses on the first of the next month, across a year and in February', () => {
    expect(reversalDate('2026-12')).toBe('2027-01-01');
    expect(monthEnd('2028-02')).toBe('2028-02-29');
    expect(monthEnd('2026-02')).toBe('2026-02-28');
    expect(monthEnd('2026-12-15')).toBe('2026-12-31');
  });
});

describe('calc/close (SPEC 4.11)', () => {
  const facts = (closed: string[], currentMonth = '2026-12', firstMonth: string | null = '2026-08') => ({
    firstMonth,
    closed: new Set(closed),
    currentMonth,
  });

  it('closes months in order from the first month with books, never the month in progress', () => {
    expect(nextToClose(facts([]))).toBe('2026-08');
    expect(nextToClose(facts(['2026-08', '2026-09']))).toBe('2026-10');
    expect(nextToClose(facts(['2026-08', '2026-09', '2026-10', '2026-11']))).toBeNull();
    expect(nextToClose(facts([], '2026-12', null))).toBeNull();
    expect(monthState('2026-08', facts([]))).toBe('next');
    expect(monthState('2026-09', facts([]))).toBe('waiting');
    expect(monthState('2026-12', facts([]))).toBe('in_progress');
    expect(monthState('2027-01', facts([]))).toBe('future');
    expect(monthState('2026-08', facts(['2026-08']))).toBe('closed');
    expect(blockingEarlierMonth('2026-11', facts(['2026-08']))).toBe('2026-09');
    expect(blockingEarlierMonth('2026-09', facts(['2026-08']))).toBeNull();
  });

  it('only the latest closed month reopens', () => {
    expect(latestClosed(new Set(['2026-08', '2026-10', '2026-09']))).toBe('2026-10');
    expect(latestClosed(new Set())).toBeNull();
  });

  it('moves and lists months across years', () => {
    expect(addMonths('2026-11', 2)).toBe('2027-01');
    expect(addMonths('2026-01', -1)).toBe('2025-12');
    expect(monthsBetween('2026-10', '2027-01')).toEqual(['2026-10', '2026-11', '2026-12', '2027-01']);
    expect(monthsBetween('2026-10', '2026-09')).toEqual([]);
  });

  it('blocked steps must clear, warnings need a tick, tasks need to be done', () => {
    const tick = { by: 'u', name: 'Pat', at: '2026-11-02T10:00:00Z' };
    const steps: StepState[] = [
      { key: 'bank_matched', status: 'done', ticked: null },
      { key: 'invoices_sent', status: 'blocked', ticked: null },
      { key: 'payroll_booked', status: 'warning', ticked: null },
      { key: 'sync_clear', status: 'na', ticked: null },
    ];
    expect(stepClear({ status: 'warning', ticked: tick })).toBe(true);
    expect(stepClear({ status: 'blocked', ticked: tick })).toBe(false);
    const first = readiness(steps, [{ id: 't1', title: 'Send the pack', done: false }]);
    expect(first).toMatchObject({
      ready: false,
      clear: 1,
      total: 4,
      waitingSteps: ['invoices_sent', 'payroll_booked'],
      waitingTasks: ['t1'],
    });
    const fixed = steps.map((step) =>
      step.key === 'invoices_sent'
        ? { ...step, status: 'done' as const }
        : step.key === 'payroll_booked'
          ? { ...step, ticked: tick }
          : step,
    );
    expect(readiness(fixed, [{ id: 't1', title: 'Send the pack', done: true }])).toMatchObject({
      ready: true,
      clear: 4,
      total: 4,
    });
  });
});

describe('calc/statements (SPEC 4.13)', () => {
  const acct = (
    number: string,
    type: AccountAmounts['type'],
    debit: number,
    credit: number,
    subtype = type === 'revenue' ? 'revenue' : type === 'expense' ? 'expense' : type,
    systemKey: string | null = null,
  ): AccountAmounts => ({
    accountId: number,
    number,
    name: `Account ${number}`,
    type,
    subtype,
    systemKey,
    debitCents: B(debit),
    creditCents: B(credit),
  });

  it('profit and loss: income less cost of service is gross profit; less expenses is net profit; contra income is negative', () => {
    const pl = buildProfitAndLoss('2026-10-01', '2026-10-31', [
      acct('4000', 'revenue', 0, 1_000_000),
      acct('4900', 'revenue', 20_000, 0),
      acct('4950', 'revenue', 0, 350_000),
      acct('5000', 'expense', 400_000, 0, 'cost_of_service'),
      acct('6000', 'expense', 150_000, 0),
      acct('6800', 'expense', 1_000, 1_000),
    ]);
    expect(pl.income.totalCents).toBe('1330000');
    expect(pl.income.lines.map((line) => line.amountCents)).toEqual(['1000000', '-20000', '350000']);
    expect(pl.costOfService.totalCents).toBe('400000');
    expect(pl.grossProfitCents).toBe('930000');
    expect(pl.expenses.lines).toHaveLength(1);
    expect(pl.netProfitCents).toBe('780000');
  });

  it('balance sheet: earnings join equity so what you own equals what you owe plus equity', () => {
    const bs = buildBalanceSheet(
      '2026-10-31',
      [
        acct('1000', 'asset', 900_000, 100_000),
        acct('1100', 'asset', 500_000, 0),
        acct('2000', 'liability', 0, 200_000),
        acct('3000', 'equity', 0, 300_000),
        acct('3100', 'equity', 0, 0, 'equity', 'retained_earnings'),
      ],
      { priorCents: B(250_000), currentCents: B(550_000) },
    );
    expect(bs.assets.totalCents).toBe('1300000');
    expect(bs.liabilities.totalCents).toBe('200000');
    expect(bs.equity.lines.map((line) => [line.name, line.amountCents])).toEqual([
      ['Account 3000', '300000'],
      ['Account 3100', '250000'],
      ['Current year earnings', '550000'],
    ]);
    expect(bs.liabilitiesAndEquityCents).toBe('1300000');
    expect(bs.balanced).toBe(true);
  });

  it('fiscal years and the prior period for Compare', () => {
    expect(fiscalYearStart('2026-10-31', 1)).toBe('2026-01-01');
    expect(fiscalYearStart('2026-03-31', 7)).toBe('2025-07-01');
    expect(fiscalYearStart('2026-07-01', 7)).toBe('2026-07-01');
    expect(priorPeriod('2026-10-01', '2026-10-31')).toEqual({ from: '2026-09-01', to: '2026-09-30' });
    expect(priorPeriod('2026-01-01', '2026-03-31')).toEqual({ from: '2025-10-01', to: '2025-12-31' });
    expect(priorPeriod('2026-01-01', '2026-12-31')).toEqual({ from: '2025-01-01', to: '2025-12-31' });
  });
});
