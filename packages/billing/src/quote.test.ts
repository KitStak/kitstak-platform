import { describe, expect, it } from 'vitest';
import { type PlanSelection, PRODUCT_IDS, allPriceKeys, formatMoney, priceKeySteps, stepsAmount } from './catalog';
import { quote, quoteSummaryLines } from './quote';

/** The reference carts in CONTRACTS section 4.3. Asserted to the cent. Tiered prices of 2026-12-07. */
const CARTS: readonly { name: string; selection: PlanSelection; total: number; shown: string; perMonth?: string }[] = [
  { name: '1 Pulse 1 user', selection: { products: ['pulse'], seats: 1, warehouses: 1, people: 1, interval: 'monthly' }, total: 17900, shown: '$179.00' },
  { name: '2 CRM 5 seats', selection: { products: ['crm'], seats: 5, warehouses: 1, people: 1, interval: 'monthly' }, total: 4900, shown: '$49.00' },
  {
    name: '3 CRM 5 seats, WMS 1 warehouse',
    selection: { products: ['crm', 'wms'], seats: 5, warehouses: 1, people: 1, interval: 'monthly' },
    // WMS $1,329 is the largest line, so it keeps its full price. CRM Starter $49 less 20% = $39.20.
    total: 136820,
    shown: '$1,368.20',
  },
  {
    name: '4 CRM 5 seats, WMS 1 warehouse, yearly',
    selection: { products: ['crm', 'wms'], seats: 5, warehouses: 1, people: 1, interval: 'yearly' },
    // $13,555.80 for the WMS + $399.84 for CRM Starter (12 x $49 less 15%, less 20%).
    total: 1395564,
    shown: '$13,955.64',
    perMonth: '$1,162.97',
  },
  {
    name: '5 Pulse, CRM 1 seat, yearly',
    selection: { products: ['crm', 'pulse'], seats: 1, warehouses: 1, people: 1, interval: 'yearly' },
    // Pulse $179 is larger than CRM $49: $1,825.80 + $399.84.
    total: 222564,
    shown: '$2,225.64',
    perMonth: '$185.47',
  },
  {
    name: '6 CRM and Projects 10 seats, WMS 2, Pulse',
    selection: { products: ['crm', 'wms', 'projects', 'pulse'], seats: 10, warehouses: 2, people: 1, interval: 'monthly' },
    // 2 x $1,329 for the WMS, then 80% of (CRM $79 + Projects $79 + Pulse $224). 10 users = Starter + 5 extra.
    total: 296360,
    shown: '$2,963.60',
  },
  {
    name: '7 same as 6, yearly',
    selection: { products: ['crm', 'wms', 'projects', 'pulse'], seats: 10, warehouses: 2, people: 1, interval: 'yearly' },
    total: 3022872,
    shown: '$30,228.72',
    perMonth: '$2,519.06',
  },
  {
    name: '8 Projects 3 seats, yearly',
    selection: { products: ['projects'], seats: 3, warehouses: 1, people: 1, interval: 'yearly' },
    total: 49980,
    shown: '$499.80',
    perMonth: '$41.65',
  },
  { name: '9 WMS 3 warehouses', selection: { products: ['wms'], seats: 1, warehouses: 3, people: 1, interval: 'monthly' }, total: 398700, shown: '$3,987.00' },
  // Crew Starter covers up to 10 people for $35.
  { name: '10 Crew 2 people', selection: { products: ['crew'], seats: 1, warehouses: 1, people: 2, interval: 'monthly' }, total: 3500, shown: '$35.00' },
  {
    // Adding a small app never takes money off the WMS: $1,329 + Crew $35 less 20%.
    name: '11 WMS 1 warehouse, Crew 1 person',
    selection: { products: ['wms', 'crew'], seats: 1, warehouses: 1, people: 1, interval: 'monthly' },
    total: 135700,
    shown: '$1,357.00',
  },
  {
    // The owner's reference team: 5 people, 1 warehouse, 10 on the floor, every app.
    // List $1,820. With the bundle: $1,329 + 80% of ($49 + $49 + $179 + $35 + $179).
    name: '12 every app, 5 seats, 1 warehouse, 10 people',
    selection: { products: ['crm', 'wms', 'projects', 'pulse', 'crew', 'ledger'], seats: 5, warehouses: 1, people: 10, interval: 'monthly' },
    total: 172180,
    shown: '$1,721.80',
  },
];

describe('quote: the reference carts', () => {
  it.each(CARTS)('$name is $shown', ({ selection, total, shown, perMonth }) => {
    const q = quote(selection);
    expect(q.totalCents).toBe(total);
    expect(formatMoney(q.totalCents)).toBe(shown);
    if (perMonth) expect(formatMoney(q.monthlyEquivalentCents)).toBe(perMonth);
    // The identity: list minus the two discounts is the total.
    expect(q.listPeriodCents - q.yearlySavingsCents - q.bundleSavingsCents).toBe(q.totalCents);
    // Each line is what the gateway's graduated steps charge for its count.
    expect(q.lines.reduce((sum, line) => sum + stepsAmount(priceKeySteps(line.priceKey), line.quantity), 0)).toBe(total);
    for (const line of q.lines) expect(line.amountCents).toBe(stepsAmount(priceKeySteps(line.priceKey), line.quantity));
    expect(Number.isInteger(q.monthlyEquivalentCents)).toBe(true);
  });

  it('shows list price and each discount as its own amount', () => {
    const monthly = quote(CARTS[2].selection);
    // List $49 + $1,329. Only CRM is discounted: 20% of $49.
    expect(monthly.listPeriodCents).toBe(137800);
    expect(monthly.bundleSavingsCents).toBe(980);
    expect(monthly.yearlySavingsCents).toBe(0);
    expect(monthly.bundleAnchor).toBe('wms');
    expect(monthly.lines.map((line) => line.bundled)).toEqual([true, false]);

    const yearly = quote(CARTS[3].selection);
    // 12 x $1,378. Yearly saves 15% of that. The bundle saves 20% of CRM's yearly $499.80.
    expect(yearly.listPeriodCents).toBe(1653600);
    expect(yearly.yearlySavingsCents).toBe(248040);
    expect(yearly.bundleSavingsCents).toBe(9996);
    expect(yearly.periodMonths).toBe(12);

    expect(quote(CARTS[5].selection).listPeriodCents).toBe(304000);
    expect(quote(CARTS[0].selection).bundleAnchor).toBeNull();
  });
});

describe('quote lines', () => {
  it('writes the math in plain words', () => {
    const q = quote({ products: ['crm', 'wms', 'pulse'], seats: 5, warehouses: 1, people: 1, interval: 'monthly' });
    expect(q.lines.map((line) => line.math)).toEqual([
      'CRM: 5 users on Starter (up to 5) = $49 per month',
      'WMS: 1 warehouse x $1,329 = $1,329 per month',
      'Pulse: 5 users on Starter (up to 5) = $179 per month',
    ]);
    expect(q.lines.map((line) => line.unitLabel)).toEqual(['users', 'warehouse', 'users']);
    expect(quote({ products: ['crm'], seats: 18, warehouses: 1, people: 1, interval: 'monthly' }).lines[0].math).toBe(
      'CRM: 18 users on Team (up to 15) + 3 extra x $6 = $118 per month',
    );
    expect(quote({ products: ['crew'], seats: 1, warehouses: 1, people: 2, interval: 'monthly' }).lines[0].math).toBe('Crew: 2 people on Starter (up to 10) = $35 per month');
    expect(quote({ products: ['crew'], seats: 1, warehouses: 1, people: 12, interval: 'monthly' }).lines[0].math).toBe(
      'Crew: 12 people on Starter (up to 10) + 2 extra x $3 = $41 per month',
    );
    expect(quote({ products: ['crew'], seats: 1, warehouses: 1, people: 1, interval: 'monthly' }).lines[0].math).toBe('Crew: 1 person on Starter (up to 10) = $35 per month');
  });

  it('carries the tier and the line amounts', () => {
    const line = quote({ products: ['crm'], seats: 18, warehouses: 1, people: 1, interval: 'monthly' }).lines[0];
    expect(line.tier).toMatchObject({ tier: { name: 'Team', upTo: 15 }, extraUnits: 3, monthlyCents: 11800 });
    expect(line.listMonthlyCents).toBe(11800);
    expect(line.amountCents).toBe(11800);
    expect(quote({ products: ['wms'], seats: 1, warehouses: 2, people: 1, interval: 'monthly' }).lines[0].tier).toBeNull();
  });

  it('uses bundle and yearly price keys when they apply', () => {
    expect(quote({ products: ['crm'], seats: 2, warehouses: 1, people: 1, interval: 'monthly' }).lines[0].priceKey).toBe('kitstak_crm_monthly');
    const bundleYearly = quote({ products: ['crm', 'projects'], seats: 2, warehouses: 1, people: 1, interval: 'yearly' });
    expect(bundleYearly.isBundle).toBe(true);
    // CRM and Projects tie at $49; the tie goes to CRM (PRODUCT_IDS order), so Projects gets the bundle price.
    expect(bundleYearly.lines.map((line) => line.priceKey)).toEqual(['kitstak_crm_yearly', 'kitstak_projects_yearly_bundle']);
    expect(bundleYearly.lines[0].amountCents).toBe(49980);
    expect(bundleYearly.lines[1].amountCents).toBe(39984);
    expect(bundleYearly.lines[0].listMonthlyCents).toBe(4900);
    for (const line of bundleYearly.lines) expect(allPriceKeys()).toContain(line.priceKey);
  });

  it('lists the reference team at $1,820 a month before the bundle', () => {
    const q = quote(CARTS[11].selection);
    expect(q.listPeriodCents).toBe(182000);
    expect(q.bundleAnchor).toBe('wms');
    expect(q.bundleSavingsCents).toBe(182000 - 172180);
  });

  it('keeps PRODUCT_IDS order and normalizes its input', () => {
    const q = quote({ products: ['pulse', 'crm'] as never, seats: 9999, warehouses: 0, people: 1, interval: 'monthly' });
    expect(q.lines.map((line) => line.product)).toEqual(['crm', 'pulse']);
    expect(q.selection.seats).toBe(500);
    expect(q.selection.warehouses).toBe(1);
    expect(PRODUCT_IDS.indexOf('crm')).toBeLessThan(PRODUCT_IDS.indexOf('pulse'));
  });

  it('an empty cart costs nothing', () => {
    const q = quote({ products: [], seats: 3, warehouses: 1, people: 1, interval: 'monthly' });
    expect(q.lines).toEqual([]);
    expect(q.totalCents).toBe(0);
    expect(q.seatLimit).toBeNull();
  });

  it('says talk to us above 100 users or 500 people on the floor', () => {
    const base = { warehouses: 1, people: 1, interval: 'monthly' } as const;
    expect(quote({ ...base, products: ['crm'], seats: 100 }).talkToUs).toBe(false);
    expect(quote({ ...base, products: ['crm'], seats: 101 }).talkToUs).toBe(true);
    expect(quote({ ...base, products: ['pulse'], seats: 101 }).talkToUs).toBe(true);
    // Seats only count with an app priced per user.
    expect(quote({ ...base, products: ['wms'], seats: 101 }).talkToUs).toBe(false);
    expect(quote({ ...base, products: ['crew'], seats: 1, people: 500 }).talkToUs).toBe(false);
    expect(quote({ ...base, products: ['crew'], seats: 1, people: 501 }).talkToUs).toBe(true);
    expect(quote({ ...base, products: ['crm'], seats: 1, people: 501 }).talkToUs).toBe(false);
    expect(quote({ ...base, products: ['crm', 'pulse'], seats: 60 }).seatLimit).toBe(60);
  });
});

describe('quoteSummaryLines', () => {
  it('lists list price, discounts and total, in order', () => {
    const lines = quoteSummaryLines(quote(CARTS[3].selection));
    expect(lines).toEqual([
      { label: 'List price for 12 months', amountCents: 1653600, kind: 'list' },
      { label: 'Yearly discount (15%)', amountCents: -248040, kind: 'discount' },
      { label: 'Bundle discount (20% off every app but WMS)', amountCents: -9996, kind: 'discount' },
      { label: 'Total per year', amountCents: 1395564, kind: 'total' },
    ]);
    expect(lines.reduce((sum, line) => (line.kind === 'total' ? sum : sum + line.amountCents), 0)).toBe(1395564);
  });

  it('leaves out discounts that do not apply', () => {
    expect(quoteSummaryLines(quote(CARTS[1].selection))).toEqual([
      { label: 'List price', amountCents: 4900, kind: 'list' },
      { label: 'Total per month', amountCents: 4900, kind: 'total' },
    ]);
  });
});
