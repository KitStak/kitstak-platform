import { describe, expect, it } from 'vitest';
import { type PlanSelection, PRODUCT_IDS, allPriceKeys, formatMoney, priceKeyCents } from './catalog';
import { quote, quoteSummaryLines } from './quote';

/** The reference carts in CONTRACTS section 4.3. Asserted to the cent. Prices of 2026-12-07. */
const CARTS: readonly {
  name: string;
  selection: PlanSelection;
  total: number;
  shown: string;
  perMonth?: string;
}[] = [
  {
    name: '1 Pulse',
    selection: { products: ['pulse'], seats: 1, warehouses: 1, people: 1, interval: 'monthly' },
    total: 16900,
    shown: '$169.00',
  },
  {
    name: '2 CRM 5 seats',
    selection: { products: ['crm'], seats: 5, warehouses: 1, people: 1, interval: 'monthly' },
    total: 24500,
    shown: '$245.00',
  },
  {
    name: '3 CRM 5 seats, WMS 1 warehouse',
    selection: { products: ['crm', 'wms'], seats: 5, warehouses: 1, people: 1, interval: 'monthly' },
    // WMS $1,329 is the largest line, so it keeps its full price. CRM 5 x $39.20 = $196.
    total: 152500,
    shown: '$1,525.00',
  },
  {
    name: '4 CRM 5 seats, WMS 1 warehouse, yearly',
    selection: { products: ['crm', 'wms'], seats: 5, warehouses: 1, people: 1, interval: 'yearly' },
    // $13,555.80 for the WMS + 5 x $399.84 for CRM.
    total: 1555500,
    shown: '$15,555.00',
    perMonth: '$1,296.25',
  },
  {
    name: '5 Pulse, CRM 1 seat, yearly',
    selection: { products: ['crm', 'pulse'], seats: 1, warehouses: 1, people: 1, interval: 'yearly' },
    // Pulse $169 is larger than 1 CRM seat at $49: $1,723.80 + $399.84.
    total: 212364,
    shown: '$2,123.64',
    perMonth: '$176.97',
  },
  {
    name: '6 CRM and Projects 10 seats, WMS 2, Pulse',
    selection: {
      products: ['crm', 'wms', 'projects', 'pulse'],
      seats: 10,
      warehouses: 2,
      people: 1,
      interval: 'monthly',
    },
    // 2 x $1,329 for the WMS, then 80% of ($490 + $220 + $169).
    total: 336120,
    shown: '$3,361.20',
  },
  {
    name: '7 same as 6, yearly',
    selection: {
      products: ['crm', 'wms', 'projects', 'pulse'],
      seats: 10,
      warehouses: 2,
      people: 1,
      interval: 'yearly',
    },
    total: 3428424,
    shown: '$34,284.24',
    perMonth: '$2,857.02',
  },
  {
    name: '8 Projects 3 seats, yearly',
    selection: { products: ['projects'], seats: 3, warehouses: 1, people: 1, interval: 'yearly' },
    total: 67320,
    shown: '$673.20',
    perMonth: '$56.10',
  },
  {
    name: '9 WMS 3 warehouses',
    selection: { products: ['wms'], seats: 1, warehouses: 3, people: 1, interval: 'monthly' },
    total: 398700,
    shown: '$3,987.00',
  },
  // Crew charges for at least 5 people: 5 x $7.
  {
    name: '10 Crew 2 people',
    selection: { products: ['crew'], seats: 1, warehouses: 1, people: 2, interval: 'monthly' },
    total: 3500,
    shown: '$35.00',
  },
  {
    // Adding a small app never takes money off the WMS: $1,329 + 5 x $5.60.
    name: '11 WMS 1 warehouse, Crew 1 person',
    selection: { products: ['wms', 'crew'], seats: 1, warehouses: 1, people: 1, interval: 'monthly' },
    total: 135700,
    shown: '$1,357.00',
  },
  {
    // The owner's example team: 5 people, 1 warehouse, 10 on the floor, every app.
    // $1,329 + 80% of ($245 + $110 + $169 + $70 + $169).
    name: '12 every app, 5 seats, 1 warehouse, 10 people',
    selection: {
      products: ['crm', 'wms', 'projects', 'pulse', 'crew', 'ledger'],
      seats: 5,
      warehouses: 1,
      people: 10,
      interval: 'monthly',
    },
    total: 193940,
    shown: '$1,939.40',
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
    // The total is plain unit amount x quantity with the price the gateway charges.
    expect(q.lines.reduce((sum, line) => sum + priceKeyCents(line.priceKey) * line.quantity, 0)).toBe(total);
    expect(Number.isInteger(q.monthlyEquivalentCents)).toBe(true);
  });

  it('shows list price and each discount as its own amount', () => {
    const monthly = quote(CARTS[2].selection);
    // List $245 + $1,329. Only CRM is discounted: 20% of $245.
    expect(monthly.listPeriodCents).toBe(157400);
    expect(monthly.bundleSavingsCents).toBe(4900);
    expect(monthly.yearlySavingsCents).toBe(0);
    expect(monthly.bundleAnchor).toBe('wms');
    expect(monthly.lines.map((line) => line.bundled)).toEqual([true, false]);

    const yearly = quote(CARTS[3].selection);
    // 12 x $1,574. Yearly saves 15% of that. The bundle saves 20% of CRM's yearly $2,499.
    expect(yearly.listPeriodCents).toBe(1888800);
    expect(yearly.yearlySavingsCents).toBe(283320);
    expect(yearly.bundleSavingsCents).toBe(49980);
    expect(yearly.periodMonths).toBe(12);

    expect(quote(CARTS[5].selection).listPeriodCents).toBe(353700);
    expect(quote(CARTS[0].selection).bundleAnchor).toBeNull();
  });
});

describe('quote lines', () => {
  it('writes the math in plain words', () => {
    const q = quote({
      products: ['crm', 'wms', 'pulse'],
      seats: 5,
      warehouses: 1,
      people: 1,
      interval: 'monthly',
    });
    expect(q.lines.map((line) => line.math)).toEqual([
      'CRM: 5 users x $49 = $245 per month',
      'WMS: 1 warehouse x $1,329 = $1,329 per month',
      // With CRM in the plan Pulse covers every seat, so the line names no limit (review round 5).
      'Pulse: $169 per month for your whole team',
    ]);
    expect(q.lines.map((line) => line.unitLabel)).toEqual(['users', 'warehouse', 'organization']);
    // Pulse alone, or with the WMS only, stops at its 5 seats and says so.
    expect(
      quote({ products: ['pulse'], seats: 3, warehouses: 1, people: 1, interval: 'monthly' }).lines[0].math,
    ).toBe('Pulse: $169 per month for your whole team, up to 5 seats');
    expect(
      quote({ products: ['wms', 'pulse'], seats: 3, warehouses: 1, people: 1, interval: 'monthly' }).lines[1]
        .math,
    ).toBe('Pulse: $169 per month for your whole team, up to 5 seats');
    expect(
      quote({ products: ['projects', 'pulse'], seats: 128, warehouses: 1, people: 1, interval: 'monthly' })
        .lines[1].math,
    ).toBe('Pulse: $169 per month for your whole team');
    // Crew names its 5 person floor when it applies, and not above it.
    expect(
      quote({ products: ['crew'], seats: 1, warehouses: 1, people: 2, interval: 'monthly' }).lines[0].math,
    ).toBe('Crew: 5 people x $7 = $35 per month (5 people minimum)');
    expect(
      quote({ products: ['crew'], seats: 1, warehouses: 1, people: 12, interval: 'monthly' }).lines[0].math,
    ).toBe('Crew: 12 people x $7 = $84 per month');
  });

  it('uses bundle and yearly price keys when they apply', () => {
    expect(
      quote({ products: ['crm'], seats: 2, warehouses: 1, people: 1, interval: 'monthly' }).lines[0].priceKey,
    ).toBe('kitstak_crm_monthly');
    const bundleYearly = quote({
      products: ['crm', 'projects'],
      seats: 2,
      warehouses: 1,
      people: 1,
      interval: 'yearly',
    });
    expect(bundleYearly.isBundle).toBe(true);
    // CRM 2 x $49 is the larger line, so it keeps its list price. Projects gets the bundle price.
    expect(bundleYearly.lines.map((line) => line.priceKey)).toEqual([
      'kitstak_crm_yearly',
      'kitstak_projects_yearly_bundle',
    ]);
    expect(bundleYearly.lines[0].unitCents).toBe(49980);
    expect(bundleYearly.lines[1].unitCents).toBe(17952);
    expect(bundleYearly.lines[0].listUnitMonthlyCents).toBe(4900);
    for (const line of bundleYearly.lines) expect(allPriceKeys()).toContain(line.priceKey);
  });

  it('keeps PRODUCT_IDS order and normalizes its input', () => {
    const q = quote({
      products: ['pulse', 'crm'] as never,
      seats: 9999,
      warehouses: 0,
      people: 1,
      interval: 'monthly',
    });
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

  it('notes when the team is bigger than Pulse covers', () => {
    expect(
      quote({ products: ['pulse'], seats: 5, warehouses: 1, people: 1, interval: 'monthly' }).pulseSeatNote,
    ).toBeNull();
    expect(
      quote({ products: ['pulse'], seats: 6, warehouses: 1, people: 1, interval: 'monthly' }).pulseSeatNote,
    ).toBe('The Pulse price covers up to 5 seats.');
    expect(
      quote({ products: ['crm'], seats: 60, warehouses: 1, people: 1, interval: 'monthly' }).pulseSeatNote,
    ).toBeNull();
    expect(
      quote({ products: ['crm', 'pulse'], seats: 60, warehouses: 1, people: 1, interval: 'monthly' })
        .seatLimit,
    ).toBe(60);
  });
});

describe('quoteSummaryLines', () => {
  it('lists list price, discounts and total, in order', () => {
    const lines = quoteSummaryLines(quote(CARTS[3].selection));
    expect(lines).toEqual([
      { label: 'List price for 12 months', amountCents: 1888800, kind: 'list' },
      { label: 'Yearly discount (15%)', amountCents: -283320, kind: 'discount' },
      { label: 'Bundle discount (20% off every app but WMS)', amountCents: -49980, kind: 'discount' },
      { label: 'Total per year', amountCents: 1555500, kind: 'total' },
    ]);
    expect(lines.reduce((sum, line) => (line.kind === 'total' ? sum : sum + line.amountCents), 0)).toBe(
      1555500,
    );
  });

  it('leaves out discounts that do not apply', () => {
    expect(quoteSummaryLines(quote(CARTS[1].selection))).toEqual([
      { label: 'List price', amountCents: 24500, kind: 'list' },
      { label: 'Total per month', amountCents: 24500, kind: 'total' },
    ]);
  });
});
