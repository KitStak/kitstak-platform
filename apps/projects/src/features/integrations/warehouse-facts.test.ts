import { describe, expect, it } from 'vitest';
import { recentOrderLine, warehouseFacts } from './warehouse-facts';

const wms = {
  skusReceived30: 0,
  receivedUrl: '/received',
  openOrders: 1,
  ordersUrl: '/orders',
  openReceipts: 0,
  receiptsUrl: '/receiving',
  shippedLast7: 0,
  lastShippedAt: null,
  shippedUrl: '/shipped',
  exceptions: 0,
  exceptionsUrl: '/exceptions',
};

describe('warehouseFacts', () => {
  it('leaves out every fact at zero', () => {
    expect(warehouseFacts(wms).map((fact) => fact.id)).toEqual(['open-orders']);
    expect(warehouseFacts({ ...wms, openOrders: 0 })).toEqual([]);
  });

  it('keeps orders (going out) and receipts (coming in) apart', () => {
    const facts = warehouseFacts({ ...wms, openReceipts: 2 });
    expect(facts.map((fact) => [fact.label, fact.value, fact.href])).toEqual([
      ['Open orders', 1, '/orders'],
      ['Open receipts', 2, '/receiving'],
    ]);
  });
});

describe('recentOrderLine', () => {
  const order = {
    id: 'o1',
    code: 'SO000006',
    status: 'Shipped',
    at: '2026-12-01T15:00:00.000Z',
    carrier: 'USPS',
    tracking: [
      { number: '9400111', url: 'https://tools.usps.com/go/TrackConfirmAction?tLabels=9400111' },
      { number: '9400112', url: null },
    ],
    labelCost: 13.7,
    currency: 'USD',
    url: '/orders/o1',
  };

  it('shows the first tracking number, how many more, and the label cost with cents', () => {
    expect(recentOrderLine(order)).toEqual({
      carrier: 'USPS',
      tracking: order.tracking[0],
      moreTracking: '+1 more',
      cost: '$13.70',
    });
  });

  it('shows no cost when the viewer may not see it or the warehouse does not pay', () => {
    const noCost = {
      id: order.id,
      code: order.code,
      status: order.status,
      at: order.at,
      carrier: order.carrier,
      tracking: order.tracking,
      currency: order.currency,
      url: order.url,
    };
    expect(recentOrderLine(noCost).cost).toBeNull();
    expect(recentOrderLine({ ...order, labelCost: null }).cost).toBeNull();
  });

  it('shows nothing for tracking before a label exists', () => {
    expect(recentOrderLine({ ...order, carrier: null, tracking: [] })).toMatchObject({
      carrier: null,
      tracking: null,
      moreTracking: null,
    });
  });
});
