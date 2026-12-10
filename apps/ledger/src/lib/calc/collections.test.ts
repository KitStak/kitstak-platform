import { describe, expect, it } from 'vitest';
import { hourInZone } from '@/lib/dates';
import {
  ageReceivables,
  bucketFor,
  daysPastDueAsOf,
  disputedAsOf,
  invoiceBalanceAsOf,
  type AgingInvoice,
} from './aging';
import { allocationOrder, allocationProblem, suggestAllocation } from './allocation';
import {
  currentOffset,
  fillReminder,
  planReminders,
  promiseOutcome,
  ruleOffsets,
  type ReminderCandidate,
} from './reminders';

const B = (n: number | string) => BigInt(n);

describe('aging buckets (4.6.1)', () => {
  it('puts each edge in its bucket: 0, 1, 30, 31, 60, 61, 90, 91', () => {
    expect([0, 1, 30, 31, 60, 61, 90, 91].map(bucketFor)).toEqual([
      'current',
      'd1_30',
      'd1_30',
      'd31_60',
      'd31_60',
      'd61_90',
      'd61_90',
      'over90',
    ]);
    expect(bucketFor(-5)).toBe('current');
  });

  it('counts the 43 day example: due 2026-10-15, as of 2026-11-27, bucket 31 to 60', () => {
    const days = daysPastDueAsOf({ issueDate: '2026-09-15', dueDate: '2026-10-15' }, '2026-11-27');
    expect(days).toBe(43);
    expect(bucketFor(days)).toBe('d31_60');
  });

  const invoice: AgingInvoice = {
    id: 'a',
    number: 'INV-1042',
    customerId: 'harbor',
    issueDate: '2026-10-01',
    dueDate: '2026-10-31',
    totalCents: B(1598566),
    reductions: [
      { date: '2026-11-05', cents: B(800000) },
      { date: '2026-11-20', cents: B(10000) },
    ],
    disputes: [{ openedOn: '2026-11-10', resolvedOn: '2026-11-25', cents: B(10866) }],
  };

  it('reads the balance as of dates before, between and after payments', () => {
    expect(invoiceBalanceAsOf(invoice, '2026-09-30')).toBe(B(0));
    expect(invoiceBalanceAsOf(invoice, '2026-10-01')).toBe(B(1598566));
    expect(invoiceBalanceAsOf(invoice, '2026-11-05')).toBe(B(798566));
    expect(invoiceBalanceAsOf(invoice, '2026-11-30')).toBe(B(788566));
  });

  it('shows a dispute only while it is open on the as of date', () => {
    expect(disputedAsOf(invoice, '2026-11-09')).toBe(B(0));
    expect(disputedAsOf(invoice, '2026-11-10')).toBe(B(10866));
    expect(disputedAsOf(invoice, '2026-11-25')).toBe(B(0));
  });

  it('keeps credits out of the buckets and totals by customer, worst first', () => {
    const late: AgingInvoice = {
      id: 'b',
      number: 'INV-1001',
      customerId: 'apex',
      issueDate: '2026-06-01',
      dueDate: '2026-07-01',
      totalCents: B(50000),
      reductions: [],
    };
    const result = ageReceivables(
      [invoice, late],
      [
        {
          id: 'cn',
          kind: 'credit_note',
          number: 'CN-1001',
          customerId: 'harbor',
          date: '2026-11-01',
          amountCents: B(2000),
          reductions: [],
        },
        {
          id: 'p',
          kind: 'payment',
          number: 'PMT-1',
          customerId: 'apex',
          date: '2026-11-02',
          amountCents: B(500),
          reductions: [{ date: '2026-11-03', cents: B(100) }],
        },
      ],
      '2026-11-27',
    );
    expect(result.totals).toEqual({
      current: B(0),
      d1_30: B(788566),
      d31_60: B(0),
      d61_90: B(0),
      over90: B(50000),
    });
    expect(result.creditNoteCents).toBe(B(2000));
    expect(result.unappliedCents).toBe(B(400));
    expect(result.totalCents).toBe(B(788566 + 50000 - 2400));
    expect(result.customers.map((row) => row.customerId)).toEqual(['harbor', 'apex']);
    expect(result.customers[1]!.oldestDaysPastDue).toBe(149);
  });

  it('leaves out voids and write offs by their dates', () => {
    const written: AgingInvoice = {
      ...invoice,
      reductions: [...invoice.reductions, { date: '2026-11-26', cents: B(788566) }],
    };
    expect(invoiceBalanceAsOf(written, '2026-11-25')).toBe(B(788566));
    expect(invoiceBalanceAsOf(written, '2026-11-26')).toBe(B(0));
    expect(ageReceivables([written], [], '2026-11-27').customers).toEqual([]);
  });
});

describe('allocation (4.6.5)', () => {
  const open = [
    { id: 'new', number: 'INV-1010', dueDate: '2026-11-30', balanceCents: B(30000), disputedCents: B(0) },
    { id: 'old', number: 'INV-1002', dueDate: '2026-10-15', balanceCents: B(50000), disputedCents: B(10000) },
    { id: 'same', number: 'INV-1009', dueDate: '2026-10-15', balanceCents: B(20000), disputedCents: B(0) },
  ];

  it('orders by due date then by number', () => {
    expect(allocationOrder(open).map((row) => row.id)).toEqual(['old', 'same', 'new']);
  });

  it('suggests oldest first and skips disputed amounts until the undisputed ones are covered', () => {
    expect(suggestAllocation(B(75000), open)).toEqual({
      applications: [
        { invoiceId: 'old', amountCents: B(40000) },
        { invoiceId: 'same', amountCents: B(20000) },
        { invoiceId: 'new', amountCents: B(15000) },
      ],
      unappliedCents: B(0),
    });
  });

  it('pays the disputed part last and leaves the rest unapplied', () => {
    expect(suggestAllocation(B(120000), open)).toEqual({
      applications: [
        { invoiceId: 'old', amountCents: B(50000) },
        { invoiceId: 'same', amountCents: B(20000) },
        { invoiceId: 'new', amountCents: B(30000) },
      ],
      unappliedCents: B(20000),
    });
  });

  it('refuses a split above a balance or above the payment', () => {
    const balances = new Map(open.map((row) => [row.id, row.balanceCents]));
    expect(allocationProblem(B(100), [{ invoiceId: 'new', amountCents: B(100) }], balances)).toBeNull();
    expect(allocationProblem(B(100000), [{ invoiceId: 'same', amountCents: B(20001) }], balances)).toMatch(
      /more than what is left/,
    );
    expect(allocationProblem(B(10), [{ invoiceId: 'same', amountCents: B(20) }], balances)).toMatch(
      /more than the payment/,
    );
    expect(allocationProblem(B(10), [{ invoiceId: 'gone', amountCents: B(5) }], balances)).toMatch(
      /not open/,
    );
  });
});

describe('reminders (4.6.2)', () => {
  const rules = [
    { offsetDays: -3, repeatEveryDays: null, maxCount: null, active: true, name: 'heads up' },
    { offsetDays: 7, repeatEveryDays: null, maxCount: null, active: true, name: '7' },
    { offsetDays: 14, repeatEveryDays: null, maxCount: null, active: true, name: '14' },
    { offsetDays: 30, repeatEveryDays: 30, maxCount: 6, active: true, name: 'monthly' },
  ];

  it('expands a repeating rule up to its count', () => {
    expect(ruleOffsets(rules[3]!, 100)).toEqual([30, 60, 90]);
    expect(ruleOffsets(rules[3]!, 1000)).toEqual([30, 60, 90, 120, 150, 180]);
    expect(ruleOffsets({ ...rules[1]!, active: false }, 100)).toEqual([]);
  });

  it('finds the latest offset reached', () => {
    expect(currentOffset(rules, -4)).toBeNull();
    expect(currentOffset(rules, -3)?.offset).toBe(-3);
    expect(currentOffset(rules, 6)?.offset).toBe(-3);
    expect(currentOffset(rules, 20)?.offset).toBe(14);
    expect(currentOffset(rules, 65)?.offset).toBe(60);
  });

  // 2026-12-01 is a Tuesday.
  const base: ReminderCandidate = {
    invoiceId: 'i1',
    customerId: 'c1',
    dueDate: '2026-11-24',
    undisputedCents: B(1000),
    invoiceRemindersOn: true,
    customerRemindersOn: true,
    promisePending: false,
    sentOffsets: [],
  };
  const plan = (
    candidates: ReminderCandidate[],
    extra: Partial<{ today: string; hour: number; sentToday: Set<string> }> = {},
  ) =>
    planReminders({
      today: '2026-12-01',
      hour: 10,
      workingDays: [1, 2, 3, 4, 5],
      rules,
      candidates,
      ...extra,
    });

  it('sends the 7 day offset once and never again', () => {
    expect(
      plan([base])
        .get('c1')
        ?.map((row) => row.offset),
    ).toEqual([7]);
    expect(plan([{ ...base, sentOffsets: [7] }]).size).toBe(0);
  });

  it('never sends an older offset after a newer one, and never more than 6', () => {
    expect(plan([{ ...base, sentOffsets: [14] }]).size).toBe(0);
    expect(plan([{ ...base, dueDate: '2026-06-01', sentOffsets: [-3, 7, 14, 30, 60, 90] }]).size).toBe(0);
  });

  it('waits for a working day and for 9:00', () => {
    expect(plan([base], { today: '2026-12-05' }).size).toBe(0);
    expect(plan([base], { hour: 8 }).size).toBe(0);
  });

  it('groups invoices into one email per customer per day', () => {
    const grouped = plan([
      base,
      { ...base, invoiceId: 'i2', dueDate: '2026-11-17' },
      { ...base, invoiceId: 'i3', customerId: 'c2' },
    ]);
    expect(grouped.get('c1')?.map((row) => [row.invoiceId, row.offset])).toEqual([
      ['i1', 7],
      ['i2', 14],
    ]);
    expect(plan([base], { sentToday: new Set(['c1']) }).size).toBe(0);
  });

  it('pauses for a pending promise, a dispute that covers the balance and switched off reminders', () => {
    expect(plan([{ ...base, promisePending: true }]).size).toBe(0);
    expect(plan([{ ...base, undisputedCents: B(0) }]).size).toBe(0);
    expect(plan([{ ...base, customerRemindersOn: false }]).size).toBe(0);
    expect(plan([{ ...base, invoiceRemindersOn: false }]).size).toBe(0);
  });

  it('fills the wording fields', () => {
    expect(
      fillReminder('Hi {customer}: {invoices} {link} {other}', {
        customer: 'Harbor',
        invoices: 'INV-1042',
        link: 'https://x',
      }),
    ).toBe('Hi Harbor: INV-1042 https://x {other}');
  });
});

describe('promises (4.6.3)', () => {
  const base = {
    today: '2026-12-01',
    promisedDate: '2026-11-28',
    graceDays: 2,
    amountCents: B(5000),
    paidSinceCents: B(0),
    balanceNowCents: B(9000),
  };
  it('stays pending through the grace days, then turns missed', () => {
    expect(promiseOutcome({ ...base, today: '2026-11-30' })).toBe('pending');
    expect(promiseOutcome(base)).toBe('missed');
  });
  it('is kept when the promised amount or the whole balance is paid', () => {
    expect(promiseOutcome({ ...base, paidSinceCents: B(5000) })).toBe('kept');
    expect(promiseOutcome({ ...base, amountCents: null, balanceNowCents: B(0) })).toBe('kept');
    expect(promiseOutcome({ ...base, amountCents: null, paidSinceCents: B(8999), today: '2026-11-29' })).toBe(
      'pending',
    );
  });
});

describe('hour in a zone', () => {
  it('reads the hour of a known instant', () => {
    expect(hourInZone('America/Chicago', new Date('2026-12-01T15:30:00Z'))).toBe(9);
    expect(hourInZone('Not/AZone', new Date('2026-12-01T15:30:00Z'))).toBe(15);
  });
});
