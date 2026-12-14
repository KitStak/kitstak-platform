import { expect, it } from 'vitest';
import { dealPricing } from './deal-pricing';

const won = { won: true, currency: 'USD', rates: { unitPrice: '57.25' }, valueCents: BigInt(57250) };
it('keeps the total separate from the explicit rate', () => {
  expect(dealPricing(won, 'USD')).toEqual({ valueCents: 57250, unitPrice: '57.25' });
  expect(dealPricing({ ...won, rates: {} }, 'USD')).toEqual({ valueCents: 57250 });
  expect(dealPricing({ ...won, valueCents: null }, 'USD')).toEqual({ valueCents: null, unitPrice: '57.25' });
});
it('withholds both prices without money access, matching currency or a won deal', () => {
  for (const result of [
    dealPricing(won, null),
    dealPricing(won, 'CAD'),
    dealPricing({ ...won, won: false }, 'USD'),
    dealPricing(undefined, 'USD'),
  ])
    expect(result).toEqual({ valueCents: null });
});
