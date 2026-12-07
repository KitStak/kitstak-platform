import { describe, expect, it } from 'vitest';
import { GRACE_DAYS, MODULES } from '@kitstak/entitlements';
import {
  BILLING_INTERVALS,
  CATALOG,
  DEFAULT_SELECTION,
  PLANNED_PRODUCTS,
  PLANNED_PRODUCT_IDS,
  PRICING_IS_PLACEHOLDER,
  PRODUCT_IDS,
  isPlannedProductId,
  allPriceKeys,
  daysLeft,
  formatDay,
  formatDayShort,
  formatMoney,
  bundleAnchor,
  isBundle,
  isBundledLine,
  isProductId,
  normalizeSelection,
  parsePriceKey,
  parseStack,
  percentLabel,
  priceKey,
  priceKeySteps,
  priceSteps,
  priceTermsLabel,
  listMonthlyCents,
  listPriceSteps,
  lineCents,
  periodCents,
  stepsAmount,
  tierFit,
  wmsIncludedOrders,
  wmsOverage,
  MAX_PEOPLE,
  productListLabel,
  quantityFor,
  seatLimitFor,
  stackParam,
  toStack,
  toggleProduct,
  trialDaysFor,
} from './catalog';

describe('catalog prices', () => {
  it('holds the agreed tiers and extra unit prices', () => {
    // The owner moved to tiers on 2026-12-07 (DECISIONS.md section 7).
    const tiers = (id: (typeof PRODUCT_IDS)[number]) =>
      CATALOG.products[id].tiers.map((tier) => [tier.name, tier.upTo, tier.monthlyCents]);
    for (const id of ['crm', 'projects'] as const) {
      expect(CATALOG.products[id].model).toBe('tiered');
      expect(tiers(id)).toEqual([['Starter', 5, 4900], ['Team', 15, 10000], ['Business', 35, 20000]]);
      expect(CATALOG.products[id].unitMonthlyCents).toBe(600);
    }
    for (const id of ['pulse', 'ledger'] as const) {
      expect(CATALOG.products[id].model).toBe('tiered');
      expect(CATALOG.products[id].quantityFrom).toBe('seats');
      expect(CATALOG.products[id].unit).toBe('user');
      expect(tiers(id)).toEqual([['Starter', 5, 17900], ['Team', 15, 25000], ['Business', 35, 37500]]);
      expect(CATALOG.products[id].unitMonthlyCents).toBe(900);
    }
    expect(tiers('crew')).toEqual([['Starter', 10, 3500], ['Team', 50, 15000], ['Business', 150, 30000]]);
    expect(CATALOG.products.crew.unitMonthlyCents).toBe(300);
    expect(CATALOG.products.crew.quantityFrom).toBe('people');
    expect(CATALOG.products.crew.unit).toBe('person');
    expect(CATALOG.products.crew.max).toBe(1000);
    expect(CATALOG.products.wms.model).toBe('per_unit');
    expect(CATALOG.products.wms.tiers).toEqual([]);
    expect(CATALOG.products.wms.unitMonthlyCents).toBe(132900);
    expect(CATALOG.wmsOrders).toEqual({ includedPerWarehouse: 10000, blockOrders: 10000, blockCents: 50000, warnAtPercent: 80 });
    expect(CATALOG.talkToUsAbove).toEqual({ seats: 100, people: 500 });
    expect(PRICING_IS_PLACEHOLDER).toBe(false);
  });

  it('matches the Stripe mapping in CONTRACTS section 5.2', () => {
    const keys = allPriceKeys();
    expect(keys).toHaveLength(24);
    expect(new Set(keys).size).toBe(24);
    // WMS is per unit: one open step at the period price.
    expect(priceKeySteps('kitstak_wms_monthly')).toEqual([{ upTo: null, flatCents: 0, unitCents: 132900 }]);
    expect(priceKeySteps('kitstak_wms_monthly_bundle')).toEqual([{ upTo: null, flatCents: 0, unitCents: 106320 }]);
    expect(priceKeySteps('kitstak_wms_yearly')).toEqual([{ upTo: null, flatCents: 0, unitCents: 1355580 }]);
    expect(priceKeySteps('kitstak_wms_yearly_bundle')).toEqual([{ upTo: null, flatCents: 0, unitCents: 1084464 }]);
    // CRM monthly list: $49 for up to 5, then $6 each with the steps that land on $100 and $200.
    expect(priceKeySteps('kitstak_crm_monthly')).toEqual([
      { upTo: 5, flatCents: 4900, unitCents: 0 },
      { upTo: 13, flatCents: 0, unitCents: 600 },
      { upTo: 14, flatCents: 0, unitCents: 300 },
      { upTo: 15, flatCents: 0, unitCents: 0 },
      { upTo: 31, flatCents: 0, unitCents: 600 },
      { upTo: 32, flatCents: 0, unitCents: 400 },
      { upTo: 35, flatCents: 0, unitCents: 0 },
      { upTo: null, flatCents: 0, unitCents: 600 },
    ]);
    // The bundle and yearly steps are the list steps x 0.8 and x 10.2.
    expect(priceKeySteps('kitstak_crm_monthly_bundle')[0]).toEqual({ upTo: 5, flatCents: 3920, unitCents: 0 });
    expect(priceKeySteps('kitstak_crm_yearly')[0]).toEqual({ upTo: 5, flatCents: 49980, unitCents: 0 });
    expect(priceKeySteps('kitstak_crm_yearly_bundle')[0]).toEqual({ upTo: 5, flatCents: 39984, unitCents: 0 });
    expect(priceKeySteps('kitstak_crew_monthly')).toEqual([
      { upTo: 10, flatCents: 3500, unitCents: 0 },
      { upTo: 48, flatCents: 0, unitCents: 300 },
      { upTo: 49, flatCents: 0, unitCents: 100 },
      { upTo: 50, flatCents: 0, unitCents: 0 },
      { upTo: 100, flatCents: 0, unitCents: 300 },
      { upTo: 150, flatCents: 0, unitCents: 0 },
      { upTo: null, flatCents: 0, unitCents: 300 },
    ]);
  });

  it('keeps the catalog constants in step with the entitlements package', () => {
    expect(CATALOG.graceDays).toBe(GRACE_DAYS);
    expect([...PRODUCT_IDS]).toEqual([...MODULES]);
    expect(CATALOG.trialDays).toBe(14);
    expect(CATALOG.wmsTrialDays).toBe(30);
    expect(CATALOG.freeRoles).toEqual(['guest', 'billing', 'warehouse']);
    expect(CATALOG.bundleMinProducts).toBe(2);
    expect(BILLING_INTERVALS).toEqual(['monthly', 'yearly']);
  });
});

describe('planned products', () => {
  it('is empty now that Crew and Ledger can be bought', () => {
    expect(PLANNED_PRODUCT_IDS).toEqual([]);
    expect(Object.keys(PLANNED_PRODUCTS)).toEqual([]);
    for (const id of ['crew', 'ledger']) {
      expect(isPlannedProductId(id)).toBe(false);
      expect(isProductId(id)).toBe(true);
      expect(parseStack(id)).toEqual([id]);
      expect(allPriceKeys().filter((key) => key.startsWith(`kitstak_${id}_`))).toHaveLength(4);
    }
  });

  it('words the price terms of the launched apps', () => {
    expect(priceTermsLabel('crew', 'monthly')).toBe('each month');
    expect(priceTermsLabel('ledger', 'yearly')).toBe('each year');
    expect(priceTermsLabel('wms', 'monthly')).toBe('per warehouse each month');
  });
});

describe('stacks', () => {
  it('cleans, orders and removes repeats', () => {
    expect(toStack(['pulse', 'crm', 'crm', 'nope'])).toEqual(['crm', 'pulse']);
    expect(parseStack('wms, CRM')).toEqual(['crm', 'wms']);
    expect(parseStack('both')).toEqual(['crm', 'wms']);
    expect(parseStack('both,pulse')).toEqual(['crm', 'wms', 'pulse']);
    expect(parseStack(null)).toEqual([]);
    expect(parseStack('  ')).toEqual([]);
    expect(stackParam(['wms', 'crm'] as never)).toBe('crm,wms');
  });

  it('toggles a product and knows a bundle', () => {
    expect(toggleProduct(['crm'], 'wms')).toEqual(['crm', 'wms']);
    expect(toggleProduct(['crm', 'wms'], 'crm')).toEqual(['wms']);
    expect(isBundle(['crm'])).toBe(false);
    expect(isBundle(['crm', 'pulse'])).toBe(true);
    expect(isProductId('wms')).toBe(true);
    expect(isProductId('billing')).toBe(false);
  });

  it('writes app lists in plain words', () => {
    expect(productListLabel(['crm'])).toBe('CRM');
    expect(productListLabel(['crm', 'wms'])).toBe('CRM and WMS');
    expect(productListLabel(['crm', 'wms', 'projects', 'pulse'])).toBe('CRM, WMS, Projects and Pulse');
  });
});

describe('normalizeSelection', () => {
  it('never throws and returns the default for junk', () => {
    for (const junk of [null, undefined, 7, 'x', [], () => 1]) {
      expect(normalizeSelection(junk)).toEqual(DEFAULT_SELECTION);
    }
    expect(DEFAULT_SELECTION).toEqual({ products: [], seats: 1, warehouses: 1, people: 1, interval: 'monthly' });
  });

  it('clamps numbers and drops unknown products', () => {
    expect(
      normalizeSelection({ products: ['wms', 'crm', 'hack', 3], seats: 99999, warehouses: -4, people: 1, interval: 'yearly', price: 1 }),
    ).toEqual({ products: ['crm', 'wms'], seats: 500, warehouses: 1, people: 1, interval: 'yearly' });
    expect(normalizeSelection({ products: 'crm,pulse', seats: '12', warehouses: 2.6, people: 1, interval: 'weekly' })).toEqual({
      products: ['crm', 'pulse'],
      seats: 12,
      warehouses: 3,
      people: 1,
      interval: 'monthly',
    });
    expect(normalizeSelection({ products: ['crm'], seats: Number.NaN, warehouses: Infinity }).seats).toBe(1);
    // Crew people: 1..1000, missing or junk reads as 1.
    expect(normalizeSelection({ products: ['crew'], people: 5000 }).people).toBe(MAX_PEOPLE);
    expect(normalizeSelection({ products: ['crew'], people: 0 }).people).toBe(1);
    expect(normalizeSelection({ products: ['crew'], people: '37' }).people).toBe(37);
    expect(normalizeSelection({ products: ['crew'], people: 12.4 }).people).toBe(12);
    expect(normalizeSelection({ products: ['crew'] }).people).toBe(1);
    expect(normalizeSelection({ products: ['crew'], people: Number.NaN }).people).toBe(1);
    expect(normalizeSelection({ products: ['crm'], interval: 'annual' }).interval).toBe('yearly');
  });

  it('is stable when applied twice', () => {
    const once = normalizeSelection({ products: ['pulse', 'crm'], seats: 7, warehouses: 3, people: 1, interval: 'yearly' });
    expect(normalizeSelection(once)).toEqual(once);
  });
});

describe('quantities and line amounts', () => {
  const selection = { products: ['crm', 'wms', 'projects', 'pulse'], seats: 10, warehouses: 2, people: 1, interval: 'monthly' } as const;

  it('counts seats for every per user app, Pulse included, and warehouses for the WMS', () => {
    expect(quantityFor('crm', selection)).toBe(10);
    expect(quantityFor('projects', selection)).toBe(10);
    expect(quantityFor('wms', selection)).toBe(2);
    expect(quantityFor('pulse', selection)).toBe(10);
  });

  it('counts Crew by people on the floor and Ledger by seats, with no Crew minimum', () => {
    const crew = { products: ['crew', 'ledger'], seats: 3, warehouses: 4, people: 42, interval: 'monthly' } as const;
    expect(quantityFor('crew', crew)).toBe(42);
    expect(quantityFor('ledger', crew)).toBe(3);
    expect(quantityFor('crew', { ...crew, people: 2 })).toBe(2);
    // 2 people still pay the Starter tier: $35 covers up to 10.
    expect(lineCents('crew', 2, 'monthly', false)).toBe(3500);
  });

  it('prices a line for the interval and the bundle', () => {
    expect(lineCents('crm', 5, 'monthly', false)).toBe(4900);
    expect(lineCents('crm', 5, 'monthly', true)).toBe(3920);
    expect(lineCents('crm', 5, 'yearly', false)).toBe(49980);
    expect(lineCents('crm', 5, 'yearly', true)).toBe(39984);
    expect(lineCents('wms', 1, 'yearly', false)).toBe(1355580);
    expect(lineCents('wms', 2, 'yearly', true)).toBe(2 * 1084464);
    expect(lineCents('ledger', 3, 'yearly', true)).toBe(146064);
  });
});

describe('tiers', () => {
  it('tierFit picks the cheapest way to cover the count, a tie goes to the bigger tier', () => {
    expect(tierFit('crm', 3)).toMatchObject({ tier: { name: 'Starter' }, extraUnits: 0, monthlyCents: 4900 });
    expect(tierFit('crm', 8)).toMatchObject({ tier: { name: 'Starter' }, extraUnits: 3, monthlyCents: 6700 });
    // 14 users: Starter + 9 = $103, Team = $100.
    expect(tierFit('crm', 14)).toMatchObject({ tier: { name: 'Team' }, extraUnits: 0, monthlyCents: 10000 });
    expect(tierFit('crm', 40)).toMatchObject({ tier: { name: 'Business' }, extraUnits: 5, monthlyCents: 23000 });
    // Crew 100: Team + 50 x $3 = $300 ties with Business $300, and Business wins (more room).
    expect(tierFit('crew', 100)).toMatchObject({ tier: { name: 'Business' }, extraUnits: 0, monthlyCents: 30000 });
    expect(tierFit('wms', 3)).toBeNull();
  });

  it('listMonthlyCents at every boundary', () => {
    const at = (id: 'crm' | 'crew' | 'pulse', counts: number[]) => counts.map((count) => listMonthlyCents(id, count) / 100);
    expect(at('crm', [5, 6, 13, 14, 15, 16, 31, 32, 35, 36, 50])).toEqual([49, 55, 97, 100, 100, 106, 196, 200, 200, 206, 290]);
    expect(at('crew', [10, 11, 48, 49, 50, 99, 100, 150, 151])).toEqual([35, 38, 149, 150, 150, 297, 300, 300, 303]);
    expect(at('pulse', [12, 13, 28, 29, 35, 36])).toEqual([242, 250, 367, 375, 375, 384]);
    expect(listMonthlyCents('wms', 3)).toBe(3 * 132900);
  });

  it('never charges more for fewer units', () => {
    for (const id of PRODUCT_IDS) {
      for (let count = 2; count <= CATALOG.products[id].max; count++) {
        expect(listMonthlyCents(id, count)).toBeGreaterThanOrEqual(listMonthlyCents(id, count - 1));
      }
    }
  });

  it.each(PRODUCT_IDS)('%s: the graduated steps are whole cents and bill exactly the tier math', (id) => {
    const list = listPriceSteps(id);
    expect(list[list.length - 1]?.upTo).toBeNull();
    for (const interval of BILLING_INTERVALS) {
      for (const bundle of [false, true]) {
        const steps = priceSteps(id, interval, bundle);
        for (const step of steps) {
          expect(Number.isInteger(step.flatCents)).toBe(true);
          expect(Number.isInteger(step.unitCents)).toBe(true);
        }
        for (let count = 1; count <= CATALOG.products[id].max; count++) {
          const want = periodCents(listMonthlyCents(id, count), interval, bundle);
          if (stepsAmount(steps, count) !== want) expect({ id, interval, bundle, count, got: stepsAmount(steps, count) }).toEqual({ id, interval, bundle, count, got: want });
        }
      }
    }
  });
});

describe('WMS order allowance', () => {
  it('includes 10,000 orders per warehouse, pooled', () => {
    expect(wmsIncludedOrders(1)).toBe(10000);
    expect(wmsIncludedOrders(2)).toBe(20000);
  });

  it('charges $500 for every started block of 10,000 past the allowance', () => {
    expect(wmsOverage(0, 1)).toEqual({ includedOrders: 10000, extraOrders: 0, blocks: 0, cents: 0 });
    expect(wmsOverage(10000, 1)).toEqual({ includedOrders: 10000, extraOrders: 0, blocks: 0, cents: 0 });
    expect(wmsOverage(10001, 1)).toEqual({ includedOrders: 10000, extraOrders: 1, blocks: 1, cents: 50000 });
    expect(wmsOverage(30001, 1)).toEqual({ includedOrders: 10000, extraOrders: 20001, blocks: 3, cents: 150000 });
    // Two warehouses pool 20,000.
    expect(wmsOverage(25000, 2)).toEqual({ includedOrders: 20000, extraOrders: 5000, blocks: 1, cents: 50000 });
    expect(wmsOverage(20000, 2).cents).toBe(0);
  });
});

describe('bundle anchor and trial length', () => {
  const base = { seats: 1, warehouses: 1, people: 1, interval: 'monthly' } as const;

  it('has no anchor with one app', () => {
    expect(bundleAnchor({ ...base, products: ['wms'] })).toBeNull();
    expect(isBundledLine('wms', { ...base, products: ['wms'] })).toBe(false);
  });

  it('keeps the largest line at full price and discounts the rest', () => {
    // WMS $1,329 is larger than Crew Starter $35, so a small app never takes money off the WMS.
    const plan = { ...base, products: ['wms', 'crew'] } as const;
    expect(bundleAnchor(plan)).toBe('wms');
    expect(isBundledLine('wms', plan)).toBe(false);
    expect(isBundledLine('crew', plan)).toBe(true);
    expect(isBundledLine('ledger', plan)).toBe(false);
  });

  it('moves the anchor when another line grows larger, whatever the billing period', () => {
    // 223 CRM seats = $200 + 188 x $6 = $1,328, under $1,329. 224 seats = $1,334 is over it.
    const under = { ...base, products: ['crm', 'wms'], seats: 223 } as const;
    expect(bundleAnchor(under)).toBe('wms');
    expect(bundleAnchor({ ...under, seats: 224 })).toBe('crm');
    expect(bundleAnchor({ ...under, seats: 224, interval: 'yearly' })).toBe('crm');
  });

  it('breaks a tie in PRODUCT_IDS order', () => {
    // Pulse and Ledger are both $179 for up to 5 users.
    expect(bundleAnchor({ ...base, products: ['pulse', 'ledger'] })).toBe('pulse');
  });

  it('gives a WMS trial 30 days and any other trial 14', () => {
    expect(trialDaysFor(['crm'])).toBe(14);
    expect(trialDaysFor(['crm', 'wms'])).toBe(30);
    expect(trialDaysFor([])).toBe(14);
  });

  it('seatLimitFor: the seat count with any per user app, Pulse and Ledger included; WMS or Crew alone has no limit', () => {
    expect(seatLimitFor({ products: ['crm'], seats: 7, warehouses: 1, people: 1, interval: 'monthly' })).toBe(7);
    expect(seatLimitFor({ products: ['projects', 'pulse'], seats: 12, warehouses: 1, people: 1, interval: 'monthly' })).toBe(12);
    expect(seatLimitFor({ products: ['pulse'], seats: 12, warehouses: 1, people: 1, interval: 'monthly' })).toBe(12);
    expect(seatLimitFor({ products: ['wms', 'pulse'], seats: 2, warehouses: 1, people: 1, interval: 'monthly' })).toBe(2);
    expect(seatLimitFor({ products: ['wms'], seats: 9, warehouses: 1, people: 1, interval: 'monthly' })).toBeNull();
    expect(seatLimitFor({ products: ['ledger'], seats: 9, warehouses: 1, people: 1, interval: 'monthly' })).toBe(9);
    expect(seatLimitFor({ products: ['crew'], seats: 9, warehouses: 1, people: 300, interval: 'monthly' })).toBeNull();
    expect(seatLimitFor({ products: ['crm', 'crew', 'ledger'], seats: 9, warehouses: 1, people: 300, interval: 'monthly' })).toBe(9);
    expect(seatLimitFor({ products: [], seats: 9, warehouses: 1, people: 1, interval: 'monthly' })).toBeNull();
  });
});

describe('price keys', () => {
  it('builds and parses, both ways', () => {
    expect(priceKey('crm', 'monthly', false)).toBe('kitstak_crm_monthly');
    expect(priceKey('wms', 'yearly', true)).toBe('kitstak_wms_yearly_bundle');
    for (const key of allPriceKeys()) {
      const parsed = parsePriceKey(key);
      expect(parsed).not.toBeNull();
      if (parsed) expect(priceKey(parsed.product, parsed.interval, parsed.bundle)).toBe(key);
    }
  });

  it('refuses keys it does not know (the old tier products never match)', () => {
    for (const key of ['starter_monthly', 'kitstak_billing_monthly', 'kitstak_crm_weekly', 'kitstak_crm_monthly_bundle_x', '']) {
      expect(parsePriceKey(key)).toBeNull();
    }
  });
});

describe('formatting', () => {
  it('formatMoney never rounds', () => {
    expect(formatMoney(147900)).toBe('$1,479.00');
    expect(formatMoney(39520)).toBe('$395.20');
    expect(formatMoney(2900, { trimZeroCents: true })).toBe('$29');
    expect(formatMoney(2320, { trimZeroCents: true })).toBe('$23.20');
    expect(formatMoney(-9880)).toBe('-$98.80');
    expect(formatMoney(0)).toBe('$0.00');
    expect(formatMoney(5)).toBe('$0.05');
    expect(formatMoney(403104)).toBe('$4,031.04');
    expect(formatMoney(123456789)).toBe('$1,234,567.89');
    expect(formatMoney(99)).toBe('$0.99');
  });

  it('writes percent labels and dates one way', () => {
    expect(percentLabel(20)).toBe('20%');
    const date = new Date('2026-12-07T15:30:00.000Z');
    expect(formatDay(date)).toBe('Dec 7, 2026');
    expect(formatDayShort(date)).toBe('Dec 7');
    // Late evening in Los Angeles is still Dec 7 there when UTC says Dec 8.
    expect(formatDay(new Date('2026-12-08T05:00:00.000Z'), 'America/Los_Angeles')).toBe('Dec 7, 2026');
    expect(formatDay(date, 'Not/AZone')).toBe('Dec 7, 2026');
  });

  it('daysLeft rounds up and never goes below 0', () => {
    const now = new Date('2026-11-23T12:00:00.000Z');
    expect(daysLeft(new Date('2026-12-07T12:00:00.000Z'), now)).toBe(14);
    expect(daysLeft(new Date('2026-11-23T12:00:01.000Z'), now)).toBe(1);
    expect(daysLeft(new Date('2026-11-25T11:00:00.000Z'), now)).toBe(2);
    expect(daysLeft(now, now)).toBe(0);
    expect(daysLeft(new Date('2026-11-01T00:00:00.000Z'), now)).toBe(0);
  });
});
