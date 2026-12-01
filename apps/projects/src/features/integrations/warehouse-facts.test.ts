import { describe, expect, it } from 'vitest';
import { warehouseFacts } from './warehouse-facts';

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
