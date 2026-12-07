/**
 * One price to the cent, everywhere (docs/billing/SPEC.md section 16, must have 3). For the reference
 * carts of CONTRACTS section 4.3, these three numbers are the same:
 *
 *  1. what every screen shows: `quote().totalCents`,
 *  2. what Stripe would charge: each price in the Stripe mapping (built from the catalog by lookup
 *     key, CONTRACTS 5.2) billed for its quantity, by its graduated tiers or per unit amount,
 *  3. what the test gateway does charge: the total of the first invoice of a real test checkout.
 *
 * The third part runs against the local dev Postgres and is skipped when it is not reachable.
 */
import { afterAll, describe, expect, it, vi } from 'vitest';
import { CATALOG, type PlanSelection, formatMoney, isBundle, isBundledLine, lineCents, parsePriceKey, quantityFor } from '../src/catalog';
import { completeTestCheckout } from '../src/gateway/test';
import { quote } from '../src/quote';
import { checkoutPreview, createCheckout } from '../src/server/checkout';
import { listInvoices } from '../src/server/invoices';
import { getPlanState } from '../src/server/state';
import { createTestOrg, openTestDb, removeTestOrg, testRuntime, type TestOrg } from '../src/testing/db';
import { type PriceSpec, buildStripeSpec } from '../scripts/stripe-setup-lib';

const { pool, db, available } = await openTestDb();
vi.setConfig({ testTimeout: 60_000 });

const CARTS: readonly { name: string; selection: PlanSelection; total: number; shown: string }[] = [
  { name: '1 Pulse 1 user', selection: { products: ['pulse'], seats: 1, warehouses: 1, people: 1, interval: 'monthly' }, total: 17900, shown: '$179.00' },
  { name: '2 CRM 5 seats', selection: { products: ['crm'], seats: 5, warehouses: 1, people: 1, interval: 'monthly' }, total: 4900, shown: '$49.00' },
  { name: '3 CRM 5 seats, WMS 1 warehouse', selection: { products: ['crm', 'wms'], seats: 5, warehouses: 1, people: 1, interval: 'monthly' }, total: 136820, shown: '$1,368.20' },
  { name: '4 CRM 5 seats, WMS 1 warehouse, yearly', selection: { products: ['crm', 'wms'], seats: 5, warehouses: 1, people: 1, interval: 'yearly' }, total: 1395564, shown: '$13,955.64' },
  { name: '5 Pulse, CRM 1 seat, yearly', selection: { products: ['crm', 'pulse'], seats: 1, warehouses: 1, people: 1, interval: 'yearly' }, total: 222564, shown: '$2,225.64' },
  { name: '6 CRM and Projects 10 seats, WMS 2, Pulse', selection: { products: ['crm', 'wms', 'projects', 'pulse'], seats: 10, warehouses: 2, people: 1, interval: 'monthly' }, total: 296360, shown: '$2,963.60' },
  { name: '7 same as 6, yearly', selection: { products: ['crm', 'wms', 'projects', 'pulse'], seats: 10, warehouses: 2, people: 1, interval: 'yearly' }, total: 3022872, shown: '$30,228.72' },
  { name: '8 Projects 3 seats, yearly', selection: { products: ['projects'], seats: 3, warehouses: 1, people: 1, interval: 'yearly' }, total: 49980, shown: '$499.80' },
  { name: '9 WMS 3 warehouses', selection: { products: ['wms'], seats: 1, warehouses: 3, people: 1, interval: 'monthly' }, total: 398700, shown: '$3,987.00' },
  // Tiers of 2026-12-07: Crew 25 people is Starter $35 + 15 extra x $3. Ledger 1 user is Starter $179.
  { name: '10 Crew 25 people', selection: { products: ['crew'], seats: 1, warehouses: 1, people: 25, interval: 'monthly' }, total: 8000, shown: '$80.00' },
  { name: '11 Ledger 1 user', selection: { products: ['ledger'], seats: 1, warehouses: 1, people: 1, interval: 'monthly' }, total: 17900, shown: '$179.00' },
  { name: '12 WMS 1, Crew 25 people, Ledger, yearly', selection: { products: ['wms', 'crew', 'ledger'], seats: 1, warehouses: 1, people: 25, interval: 'yearly' }, total: 1566924, shown: '$15,669.24' },
  { name: '13 Crew 2 people', selection: { products: ['crew'], seats: 1, warehouses: 1, people: 2, interval: 'monthly' }, total: 3500, shown: '$35.00' },
  { name: '14 WMS 1, Crew 1 person', selection: { products: ['wms', 'crew'], seats: 1, warehouses: 1, people: 1, interval: 'monthly' }, total: 135700, shown: '$1,357.00' },
  { name: '15 every app, 5 seats, 1 warehouse, 10 people', selection: { products: ['crm', 'wms', 'projects', 'pulse', 'crew', 'ledger'], seats: 5, warehouses: 1, people: 10, interval: 'monthly' }, total: 172180, shown: '$1,721.80' },
  // Crew 160 = Business $300 + 10 x $3 = $330 is the anchor. CRM 40 = $200 + 5 x $6 = $230, less 20%.
  { name: '16 CRM 40 seats, Crew 160 people', selection: { products: ['crm', 'crew'], seats: 40, warehouses: 1, people: 160, interval: 'monthly' }, total: 51400, shown: '$514.00' },
];

const spec = buildStripeSpec();
const stripePrice = new Map(spec.prices.map((price) => [price.lookup_key as string, price]));

/** What Stripe bills for one price and quantity, the way Stripe reads graduated tiers. */
function stripeAmount(price: PriceSpec, quantity: number): number {
  if (!price.tiers) return (price.unit_amount ?? 0) * quantity;
  let total = 0;
  let from = 0;
  for (const tier of price.tiers) {
    if (quantity <= from) break;
    const to = tier.up_to === 'inf' ? quantity : Math.min(quantity, tier.up_to);
    total += tier.flat_amount + (to - from) * tier.unit_amount;
    from = tier.up_to === 'inf' ? quantity : tier.up_to;
  }
  return total;
}

/** What Stripe charges for a cart: one subscription item per app, billed for its quantity. */
function stripeTotal(selection: PlanSelection): number {
  const q = quote(selection);
  let total = 0;
  for (const line of q.lines) {
    const price = stripePrice.get(line.priceKey);
    if (!price) throw new Error(`The Stripe mapping has no price for ${line.priceKey}.`);
    total += stripeAmount(price, quantityFor(line.product, q.selection));
  }
  return total;
}

const orgs: TestOrg[] = [];
afterAll(async () => {
  for (const org of orgs) await removeTestOrg(pool, org);
  await pool.end();
});

describe('price parity: the quote and the Stripe mapping', () => {
  it('the Stripe mapping has 6 products and 24 prices, all found by lookup key', () => {
    expect(spec.products.map((product) => product.id)).toEqual([
      'kitstak_crm',
      'kitstak_wms',
      'kitstak_projects',
      'kitstak_pulse',
      'kitstak_crew',
      'kitstak_ledger',
    ]);
    expect(spec.prices).toHaveLength(24);
    expect(new Set(spec.prices.map((price) => price.lookup_key)).size).toBe(24);
    for (const price of spec.prices) {
      expect(price.lookup_key.startsWith('kitstak_')).toBe(true);
      if (price.tiers) {
        expect(price.billing_scheme).toBe('tiered');
        expect(price.tiers_mode).toBe('graduated');
        expect(price.unit_amount).toBeNull();
        expect(price.tiers[price.tiers.length - 1]?.up_to).toBe('inf');
        for (const tier of price.tiers) {
          expect(Number.isInteger(tier.flat_amount)).toBe(true);
          expect(Number.isInteger(tier.unit_amount)).toBe(true);
        }
      } else {
        expect(price.billing_scheme).toBe('per_unit');
        expect(Number.isInteger(price.unit_amount)).toBe(true);
        expect(price.unit_amount).toBeGreaterThan(0);
      }
      expect(price.currency).toBe('usd');
      expect(price.tax_behavior).toBe('exclusive');
      expect(price.recurring.interval).toBe(price.lookup_key.includes('_yearly') ? 'year' : 'month');
    }
  });

  it('the Stripe mapping holds the WMS per unit amounts and graduated tiers for every other app', () => {
    const wms = Object.fromEntries(spec.prices.filter((price) => price.lookup_key.startsWith('kitstak_wms_')).map((price) => [price.lookup_key, price.unit_amount]));
    expect(wms).toEqual({
      kitstak_wms_monthly: 132900,
      kitstak_wms_monthly_bundle: 106320,
      kitstak_wms_yearly: 1355580,
      kitstak_wms_yearly_bundle: 1084464,
    });
    expect(stripePrice.get('kitstak_crm_monthly')?.tiers).toEqual([
      { up_to: 5, flat_amount: 4900, unit_amount: 0 },
      { up_to: 13, flat_amount: 0, unit_amount: 600 },
      { up_to: 14, flat_amount: 0, unit_amount: 300 },
      { up_to: 15, flat_amount: 0, unit_amount: 0 },
      { up_to: 31, flat_amount: 0, unit_amount: 600 },
      { up_to: 32, flat_amount: 0, unit_amount: 400 },
      { up_to: 35, flat_amount: 0, unit_amount: 0 },
      { up_to: 'inf', flat_amount: 0, unit_amount: 600 },
    ]);
  });

  it('Stripe and the quote agree for every app, period, bundle and count', () => {
    for (const price of spec.prices) {
      const parsed = parsePriceKey(price.lookup_key);
      if (!parsed) throw new Error(price.lookup_key);
      for (let count = 1; count <= CATALOG.products[parsed.product].max; count++) {
        const want = lineCents(parsed.product, count, parsed.interval, parsed.bundle);
        if (stripeAmount(price, count) !== want) expect({ key: price.lookup_key, count, got: stripeAmount(price, count) }).toEqual({ key: price.lookup_key, count, got: want });
      }
    }
  });

  it.each(CARTS)('$name: the quote, the Stripe total and the reference amount are all $shown', ({ selection, total, shown }) => {
    const q = quote(selection);
    expect(q.totalCents).toBe(total);
    expect(stripeTotal(selection)).toBe(total);
    expect(formatMoney(q.totalCents)).toBe(shown);
    // Every line uses the bundle price exactly when it is in a bundle and is not its largest line.
    for (const line of q.lines) expect(line.priceKey.endsWith('_bundle')).toBe(isBundledLine(line.product, q.selection));
    if (isBundle(q.selection.products)) expect(q.lines.filter((line) => !line.bundled).map((line) => line.product)).toEqual([q.bundleAnchor]);
  });
});

describe.skipIf(!available)('price parity: the test gateway charges the same', () => {
  it.each(CARTS)('$name: the first invoice is $shown', async ({ selection, total }) => {
    const org = await createTestOrg(pool);
    orgs.push(org);
    const rt = testRuntime(db, { now: () => new Date('2031-02-01T00:00:00.000Z') });
    const actor = { userId: org.owner.id, label: org.owner.name };

    const preview = await checkoutPreview(rt, { orgId: org.orgId, selection });
    expect(preview).toMatchObject({ ok: true, data: { dueTodayCents: total } });

    const checkout = await createCheckout(rt, { orgId: org.orgId, orgName: org.name, selection, actor, actorEmail: org.owner.email });
    if (!checkout.ok) throw new Error(checkout.error.message);
    expect(checkout.data.dueTodayCents).toBe(total);
    const paid = await completeTestCheckout(rt, {
      sessionId: checkout.data.sessionId,
      cardNumber: '4242 4242 4242 4242',
      expMonth: 12,
      expYear: 2035,
      cvc: '123',
      name: org.owner.name,
      postalCode: '60601',
    });
    expect(paid.ok).toBe(true);

    const invoices = await listInvoices(db, { orgId: org.orgId });
    expect(invoices).toHaveLength(1);
    expect(invoices[0]!.totalCents).toBe(total);
    expect(invoices[0]!.amountPaidCents).toBe(total);
    expect(invoices[0]!.taxCents).toBe(0);
    // Each invoice line is what Stripe bills for that price and quantity, with no rounding anywhere.
    const q = quote(selection);
    expect(invoices[0]!.lines.map((line) => line.amountCents)).toEqual(
      q.lines.map((line) => stripeAmount(stripePrice.get(line.priceKey)!, line.quantity)),
    );
    // And the plan the person now sees costs the same.
    const state = await getPlanState(rt, org.orgId);
    expect(state.phase).toBe('active');
    expect(state.quote.totalCents).toBe(total);
    expect(state.nextCharge?.amountCents).toBe(total);
  });
});
