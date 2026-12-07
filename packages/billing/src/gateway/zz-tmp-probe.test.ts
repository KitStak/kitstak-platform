import { it } from 'vitest';
import { renderInvoicePdf } from './test-pdf';
import { invoiceView } from '../invoice-view';
it('probe', () => {
  const inv: any = { id: 'i', customerId: 'c', subscriptionId: 's', number: 'TEST-0001', status: 'paid', billingReason: 'subscription_create', subtotalCents: 152500, discountCents: 0, taxCents: 0, totalCents: 152500, amountPaidCents: 152500, amountDueCents: 0,
    lines: [ { description: 'a', product: 'crm', quantity: 5, unitCents: 3920, amountCents: 19600, proration: false }, { description: 'b', product: 'wms', quantity: 1, unitCents: 132900, amountCents: 132900, proration: false } ],
    periodStart: new Date('2026-12-07'), periodEnd: new Date('2027-01-07'), issuedAt: new Date('2026-12-07'), paidAt: new Date('2026-12-07'), attemptCount: 1, nextPaymentAttempt: null, lastErrorCode: null, paymentMethodLast4: '4242', creditAppliedCents: 0, refundedCents: 0 };
  const body = Buffer.from(renderInvoicePdf({ invoice: inv, orgName: 'X', seller: { name: 'K', address: [], taxId: null, site: 'k' } as any })).toString('latin1');
  console.log([...body.matchAll(/\(((?:\\.|[^\\)])*)\) Tj/g)].map((m) => m[1]).join(' | '));
});
