import { describe, expect, it } from 'vitest';
import { ledgerTileStat, moneyHomeTiles, wholeDollars, type LedgerTileCounts } from './ledger-tile';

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
    expect(moneyHomeTiles(arOnly).map((tile) => tile.key)).toEqual(['owed']);
    const none = { ...both, seesAr: false, seesAp: false };
    expect(ledgerTileStat(none)).toBeNull();
    expect(moneyHomeTiles(none)).toEqual([]);
  });

  it('writes the two home tiles', () => {
    expect(moneyHomeTiles(both)).toEqual([
      { key: 'owed', label: 'Money owed to you', value: '$12,400', caption: '$3,101 past due on 2 invoices', path: '/collections' },
      { key: 'bills', label: 'Bills to pay this week', value: '$450', caption: '1 bill due in the next 7 days', path: '/bills' },
    ]);
  });

  it('counts bills already past due in the amount to pay, and says so first', () => {
    const late = { ...both, billsDueSoonCents: '0', billsDueSoonCount: 0, billsPastDueCents: '89830', billsPastDueCount: 2 };
    const [, bills] = moneyHomeTiles(late);
    expect(bills).toEqual({ key: 'bills', label: 'Bills to pay this week', value: '$898', caption: '$898 already past due on 2 bills, 0 bills due in the next 7 days', path: '/bills' });
    expect(ledgerTileStat(late)).toBe('$12,400 owed to you, 2 bills past due');
    const both2 = { ...late, billsDueSoonCents: '45000', billsDueSoonCount: 1 };
    expect(moneyHomeTiles(both2)[1]!.value).toBe('$1,348');
  });
});
