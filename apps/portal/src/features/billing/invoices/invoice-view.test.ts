import { describe, expect, test } from 'vitest';
import type { InvoiceRow } from '@kitstak/billing/server';
import { invoiceView } from './invoice-view';

type Line = InvoiceRow['lines'][number];
const line = (
  description: string,
  product: Line['product'],
  quantity: number,
  unitCents: number,
  amountCents: number,
  proration = false,
): Line => ({
  description,
  product,
  quantity,
  unitCents,
  amountCents,
  proration,
});
const MONTH = { periodStart: new Date('2026-12-07T00:00:00Z'), periodEnd: new Date('2027-01-07T00:00:00Z') };

describe('invoiceView', () => {
  test('a plan invoice repeats the picker lines, and the promo code is listed once', () => {
    // TEST-0001 from the review: CRM for 5 and 1 warehouse, and TEST10. The WMS is the largest app and
    // pays full price ($1,329); CRM is at the bundle price, 5 x $39.20 = $196. 10% of $1,525 is $152.50.
    const view = invoiceView({
      ...MONTH,
      lines: [
        line('KitStak CRM', 'crm', 5, 3920, 19600),
        line('KitStak WMS', 'wms', 1, 132900, 132900),
        line('Promo code TEST10 (10% off)', null, 1, -15250, -15250),
      ],
      discountCents: 15250,
      creditAppliedCents: 0,
    });
    expect(view.quote?.lines.map((entry) => entry.math)).toEqual([
      'CRM: 5 users x $49 = $245 per month',
      'WMS: 1 warehouse x $1,329 = $1,329 per month',
    ]);
    // List $245 + $1,329 = $1,574. Bundle saving on CRM only: 5 x $9.80 = $49.
    expect(view.quote?.listPeriodCents).toBe(157400);
    expect(view.quote?.bundleSavingsCents).toBe(4900);
    expect(view.quote?.bundleAnchor).toBe('wms');
    // The subtotal is the sum of the lines above it: $196 + $1,329 = $1,525.
    expect(view.subtotalCents).toBe(152500);
    expect(view.quote?.totalCents).toBe(view.subtotalCents);
    // Once, not as a table line AND as "Discount".
    expect(view.adjustments).toEqual([{ label: 'Promo code TEST10 (10% off)', amountCents: -15250 }]);
    // $1,525 - $152.50 = $1,372.50.
    expect(view.subtotalCents + view.adjustments.reduce((sum, entry) => sum + entry.amountCents, 0)).toBe(
      137250,
    );
  });

  test('a discount or credit with no line of its own is still shown, once', () => {
    const view = invoiceView({
      ...MONTH,
      // 2 x $49 = $98. 10% off is $9.80.
      lines: [line('KitStak CRM', 'crm', 2, 4900, 9800)],
      discountCents: 980,
      creditAppliedCents: 1000,
    });
    expect(view.adjustments).toEqual([
      { label: 'Discount', amountCents: -980 },
      { label: 'Credit from your account', amountCents: -1000 },
    ]);
  });

  test('a plan change keeps the gateway lines, and the subtotal still equals their sum', () => {
    const view = invoiceView({
      ...MONTH,
      lines: [
        // Half a month of a $39.20 bundle seat is $19.60.
        line('Unused time on 5 seats', 'crm', 5, -1960, -9800, true),
        line('Remaining time on 6 seats', 'crm', 6, 1960, 11760, true),
      ],
      discountCents: 0,
      creditAppliedCents: 0,
    });
    expect(view.quote).toBeNull();
    expect(view.rawLines).toHaveLength(2);
    expect(view.subtotalCents).toBe(1960);
    expect(view.adjustments).toEqual([]);
  });

  test('lines that do not match the catalog fall back to the gateway lines', () => {
    const view = invoiceView({
      ...MONTH,
      lines: [line('KitStak CRM', 'crm', 5, 2500, 12500)],
      discountCents: 0,
      creditAppliedCents: 0,
    });
    expect(view.quote).toBeNull();
    expect(view.subtotalCents).toBe(12500);
  });

  test('a yearly plan is rebuilt with the yearly discount as its own line', () => {
    const year = {
      periodStart: new Date('2026-12-07T00:00:00Z'),
      periodEnd: new Date('2027-12-07T00:00:00Z'),
    };
    // CRM yearly is $49 x 12 x 0.85 = $499.80 a seat; 2 seats = $999.60. List 2 x $588 = $1,176, so the
    // yearly discount is $176.40.
    const view = invoiceView({
      ...year,
      lines: [line('KitStak CRM', 'crm', 2, 49980, 99960)],
      discountCents: 0,
      creditAppliedCents: 0,
    });
    expect(view.quote?.interval).toBe('yearly');
    expect(view.quote?.yearlySavingsCents).toBe(17640);
    expect(view.quote?.totalCents).toBe(99960);
  });
});
