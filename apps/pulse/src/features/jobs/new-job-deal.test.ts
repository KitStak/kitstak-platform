/**
 * F-08: a won deal's value is what was sold, not what the job earns. Opening the wizard from a
 * deal puts the value in the quote as "Deal value in CRM" and never makes the job a fixed price
 * job with the deal value as its price.
 */
import { describe, expect, it } from 'vitest';
import { dealPrefill, previewJob, type WizardNumbers } from './new-job-math';

const base: WizardNumbers = {
  pricingModel: 'per_unit',
  units: '',
  unitPrice: '',
  fixedPrice: '',
  billRate: '',
  laborMode: 'hours',
  laborHours: '',
  pace: '',
  setupHours: '',
  rate: '25',
  laborClassId: null,
  materialPerUnit: '',
  partsOwner: 'client',
  otherCosts: [],
  services: [],
  targetMarginBp: 3000,
  sharedRule: 'none',
  sharedPctBp: 0,
  shared90Cents: null,
  labor90Cents: null,
};

const deal = { id: 'deal-1', name: 'BTGC2 monthly program', valueCents: 2_201_750, closeDate: '2026-11-02' };

describe('a job made from a won deal', () => {
  it('takes the deal value as the quote, never as the price', () => {
    const fields = dealPrefill(deal, { today: '2026-11-01', startDate: '2026-11-01' });
    expect(fields).toEqual({
      name: 'BTGC2 monthly program',
      dealValueCents: 2_201_750,
      startDate: '2026-11-02',
      origin: 'crm_deal',
      originRef: 'deal-1',
    });
    // Nothing about how the job charges comes from the deal.
    expect(Object.keys(fields)).not.toContain('pricingModel');
    expect(Object.keys(fields)).not.toContain('fixedPrice');
  });

  it('keeps a past close date out of the start date', () => {
    expect(
      dealPrefill({ ...deal, closeDate: '2026-10-01' }, { today: '2026-11-01', startDate: '2026-11-01' })
        .startDate,
    ).toBe('2026-11-01');
    expect(
      dealPrefill({ ...deal, valueCents: null }, { today: '2026-11-01', startDate: '2026-11-01' })
        .dealValueCents,
    ).toBeNull();
  });

  it('puts the deal value in the quote as its own revenue line, with no price typed', () => {
    const preview = previewJob({ ...base, units: '1000', dealValueCents: 2_201_750 });
    expect(preview.ready).toBe(true);
    const revenue = preview.lines.filter((line) => line.category === 'revenue');
    expect(revenue).toEqual([
      {
        category: 'revenue',
        description: 'Deal value in CRM',
        quantity: '1000',
        unit: 'unit',
        unitAmount: null,
        amountCents: 2_201_750,
      },
    ]);
    expect(preview.figures.revenueCents).toBe(BigInt(2_201_750));
    // The job's own price earns nothing yet: the deal value is not the job's revenue.
    expect(preview.priceRevenueCents).toBe(BigInt(0));
  });

  it('shows what the typed price earns next to the deal value', () => {
    const preview = previewJob({ ...base, units: '1000', unitPrice: '3', dealValueCents: 2_201_750 });
    expect(
      preview.lines.filter((line) => line.category === 'revenue').map((line) => line.amountCents),
    ).toEqual([2_201_750]);
    expect(preview.priceRevenueCents).toBe(BigInt(300_000));
  });

  it('a job with no deal is priced the same as before', () => {
    const preview = previewJob({ ...base, units: '1000', unitPrice: '3' });
    expect(preview.lines.filter((line) => line.category === 'revenue')).toEqual([
      {
        category: 'revenue',
        description: 'Units',
        quantity: '1000',
        unit: 'unit',
        unitAmount: '3',
        amountCents: 300_000,
      },
    ]);
    expect(preview.priceRevenueCents).toBe(BigInt(300_000));
  });
});
