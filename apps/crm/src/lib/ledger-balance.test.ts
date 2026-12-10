import { describe, expect, it } from 'vitest';
import { formatCents, isLedgerBalanceColumn, ledgerHeadline } from './ledger-balance';

describe('isLedgerBalanceColumn', () => {
  it('is true only for a currency column fed by Ledger', () => {
    expect(
      isLedgerBalanceColumn({ type: 'currency', settings: { currency: 'USD', source: 'ledger_balance' } }),
    ).toBe(true);
    expect(isLedgerBalanceColumn({ type: 'currency', settings: { currency: 'USD' } })).toBe(false);
    expect(isLedgerBalanceColumn({ type: 'number', settings: { source: 'ledger_balance' } })).toBe(false);
    expect(isLedgerBalanceColumn({ type: 'currency', settings: null })).toBe(false);
  });
});

describe('formatCents', () => {
  it('writes whole dollars with commas and keeps real cents', () => {
    expect(formatCents('1240000')).toBe('$12,400');
    expect(formatCents('1240050')).toBe('$12,400.50');
    expect(formatCents(5)).toBe('$0.05');
    expect(formatCents(-BigInt(2500))).toBe('($25)');
  });
});

describe('ledgerHeadline', () => {
  it('shows the amount and the days late to a person who may see money', () => {
    expect(
      ledgerHeadline({ moneyHidden: false, balanceCents: '1240000', openCount: 3, oldestDaysPastDue: 34 }),
    ).toBe('Owes $12,400 · 34 days past due');
    expect(
      ledgerHeadline({ moneyHidden: false, balanceCents: '50000', openCount: 1, oldestDaysPastDue: 0 }),
    ).toBe('Owes $500');
  });

  it('shows days and counts with no amount to a person without the money right', () => {
    expect(
      ledgerHeadline({ moneyHidden: true, balanceCents: null, openCount: 3, oldestDaysPastDue: 34 }),
    ).toBe('34 days past due · 3 open invoices');
    expect(
      ledgerHeadline({ moneyHidden: true, balanceCents: null, openCount: 1, oldestDaysPastDue: 1 }),
    ).toBe('1 day past due · 1 open invoice');
    expect(
      ledgerHeadline({ moneyHidden: true, balanceCents: null, openCount: 2, oldestDaysPastDue: null }),
    ).toBe('2 open invoices');
  });

  it('says nothing when nothing is owed, and says credit when the customer is ahead', () => {
    expect(
      ledgerHeadline({ moneyHidden: false, balanceCents: '0', openCount: 0, oldestDaysPastDue: null }),
    ).toBeNull();
    expect(
      ledgerHeadline({ moneyHidden: true, balanceCents: null, openCount: 0, oldestDaysPastDue: null }),
    ).toBeNull();
    expect(
      ledgerHeadline({ moneyHidden: false, balanceCents: '-2500', openCount: 0, oldestDaysPastDue: null }),
    ).toBe('In credit $25');
  });
});
