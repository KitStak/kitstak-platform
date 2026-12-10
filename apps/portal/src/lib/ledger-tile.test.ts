import { describe, expect, it } from 'vitest';
import { ledgerTileStat, wholeDollars, type LedgerTileCounts } from './ledger-tile';

const both: LedgerTileCounts = {
  seesAr: true,
  seesAp: true,
  owedToYouCents: '1240000',
  pastDueCents: '310050',
  pastDueCount: 2,
  billsDueSoonCents: '45000',
  billsDueSoonCount: 1,
  billsPastDueCount: 0,
};

describe('Ledger tile words', () => {
  it('says what is owed and what is due', () => {
    expect(wholeDollars('1240000')).toBe('$12,400');
    expect(ledgerTileStat(both)).toBe('$12,400 owed to you, 1 bill due this week');
    expect(ledgerTileStat(null)).toBeNull();
  });

  it('hides each side from a person without its right', () => {
    const arOnly = { ...both, seesAp: false, billsDueSoonCents: null, billsDueSoonCount: null };
    expect(ledgerTileStat(arOnly)).toBe('$12,400 owed to you');
    const none = { ...both, seesAr: false, seesAp: false };
    expect(ledgerTileStat(none)).toBeNull();
  });

  it('says bills already past due first', () => {
    const late = {
      ...both,
      billsDueSoonCents: '0',
      billsDueSoonCount: 0,
      billsPastDueCents: '89830',
      billsPastDueCount: 2,
    };
    expect(ledgerTileStat(late)).toBe('$12,400 owed to you, 2 bills past due');
  });
});
