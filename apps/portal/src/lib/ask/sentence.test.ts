import { describe, expect, test } from 'vitest';
import { marginText, moneyText, profitSentence } from './sentence';

const PERIOD = { from: '2026-07-01', to: '2026-09-30' };

describe('profitSentence', () => {
  test('says the profit, the revenue and the margin for a customer', () => {
    expect(
      profitSentence({
        subject: 'Mahco',
        period: PERIOD,
        revenueCents: 4_500_000,
        costCents: 3_266_000,
        profitCents: 1_234_000,
        marginBp: 2742,
      }),
    ).toBe('Mahco made $12,340 profit on $45,000 revenue, a 27.4% margin, from Jul 1 to Sep 30, 2026.');
  });

  test('says "you" for the whole company', () => {
    expect(
      profitSentence({
        subject: null,
        period: PERIOD,
        revenueCents: 100_000,
        costCents: 60_000,
        profitCents: 40_000,
        marginBp: 4000,
      }),
    ).toBe('You made $400 profit on $1,000 revenue, a 40% margin, from Jul 1 to Sep 30, 2026.');
  });

  test('says a loss as a loss', () => {
    expect(
      profitSentence({
        subject: 'Mahco',
        period: PERIOD,
        revenueCents: 100_000,
        costCents: 150_000,
        profitCents: -50_000,
        marginBp: -5000,
      }),
    ).toBe('Mahco lost $500 on $1,000 revenue, a -50% margin, from Jul 1 to Sep 30, 2026.');
  });

  test('leaves the margin out when there is no revenue', () => {
    expect(
      profitSentence({
        subject: 'Mahco',
        period: PERIOD,
        revenueCents: 0,
        costCents: 20_000,
        profitCents: -20_000,
        marginBp: null,
      }),
    ).toBe('Mahco had $200 of cost and no revenue from Jul 1 to Sep 30, 2026.');
  });

  test('says so when nothing was logged', () => {
    expect(
      profitSentence({
        subject: 'Mahco',
        period: PERIOD,
        revenueCents: 0,
        costCents: 0,
        profitCents: 0,
        marginBp: null,
      }),
    ).toBe('Nothing is logged in Pulse for Mahco from Jul 1 to Sep 30, 2026.');
    expect(
      profitSentence({
        subject: null,
        period: { from: '2026-12-02', to: '2026-12-02' },
        revenueCents: 0,
        costCents: 0,
        profitCents: 0,
        marginBp: null,
      }),
    ).toBe('Nothing is logged in Pulse on Dec 2, 2026.');
  });

  test('says "on" for one day', () => {
    expect(
      profitSentence({
        subject: null,
        period: { from: '2026-12-02', to: '2026-12-02' },
        revenueCents: 100_000,
        costCents: 60_000,
        profitCents: 40_000,
        marginBp: 4000,
      }),
    ).toBe('You made $400 profit on $1,000 revenue, a 40% margin, on Dec 2, 2026.');
  });
});

describe('moneyText and marginText', () => {
  test('write whole dollars and a percent', () => {
    expect(moneyText(1_234_567)).toBe('$12,346');
    expect(moneyText(-50_000)).toBe('-$500');
    expect(marginText(2742)).toBe('27.4%');
    expect(marginText(null)).toBe('n/a');
  });
});
