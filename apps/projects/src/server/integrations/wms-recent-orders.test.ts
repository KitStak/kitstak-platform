import { describe, expect, it } from 'vitest';
import { toRecentOrder, trackingUrl, type RecentOrderRow } from './wms-recent-orders';

const origin = 'https://wms.example.com';

const row = (patch: Partial<RecentOrderRow> = {}): RecentOrderRow => ({
  id: 'ord-6',
  code: 'SO000006',
  status: 'Shipped',
  at: '2026-12-01T15:00:00.000Z',
  carrier: 'USPS',
  tracking_number: null,
  tracking_numbers: [],
  shipments: [{ carrier: 'USPS', tracking: '9400111', cost: 13.7, currency: 'USD' }],
  warehouse_pays: true,
  ...patch,
});

describe('toRecentOrder', () => {
  it('rounds each carrier label in cents before adding the amounts', () => {
    const order = toRecentOrder(
      row({
        shipments: [
          { carrier: 'UPS', tracking: 'A', cost: '1.005', currency: 'USD' },
          { carrier: 'UPS', tracking: 'B', cost: 1.005, currency: 'USD' },
        ],
      }),
      { includeCost: true, wmsOrigin: origin },
    );
    expect(order.labelCost).toBe(2.02);
  });
  it('shows the order, its tracking and the label cost to a viewer who may see cost', () => {
    expect(toRecentOrder(row(), { includeCost: true, wmsOrigin: origin })).toEqual({
      id: 'ord-6',
      code: 'SO000006',
      status: 'Shipped',
      at: '2026-12-01T15:00:00.000Z',
      carrier: 'USPS',
      tracking: [{ number: '9400111', url: 'https://tools.usps.com/go/TrackConfirmAction?tLabels=9400111' }],
      labelCost: 13.7,
      currency: 'USD',
      url: 'https://wms.example.com/orders/ord-6',
    });
  });

  it('leaves the cost key out for a viewer who may not see cost', () => {
    const order = toRecentOrder(
      row({ warehouse_pays: null, shipments: [{ carrier: 'USPS', tracking: '9400111', currency: 'USD' }] }),
      {
        includeCost: false,
        wmsOrigin: origin,
      },
    );
    expect('labelCost' in order).toBe(false);
    expect(order.tracking).toHaveLength(1);
  });

  it('has no label cost when the client pays for shipping', () => {
    expect(
      toRecentOrder(row({ warehouse_pays: false }), { includeCost: true, wmsOrigin: origin }).labelCost,
    ).toBeNull();
  });

  it('sums packages in cents and dedupes tracking numbers', () => {
    const order = toRecentOrder(
      row({
        shipments: [
          { carrier: 'UPS', tracking: '1Z1', cost: 0.1, currency: 'USD' },
          { carrier: 'UPS', tracking: '1Z2', cost: 0.2, currency: 'USD' },
          { carrier: 'UPS', tracking: '1Z1', cost: 0, currency: 'USD' },
        ],
        carrier: null,
      }),
      { includeCost: true, wmsOrigin: origin },
    );
    expect(order.labelCost).toBe(0.3);
    expect(order.carrier).toBe('UPS');
    expect(order.tracking.map((entry) => entry.number)).toEqual(['1Z1', '1Z2']);
  });

  it('falls back to the numbers stored on an order shipped outside a KitStak label', () => {
    const order = toRecentOrder(
      row({ shipments: '[]', tracking_number: 'T1', tracking_numbers: '["T1","T2"]', carrier: 'FedEx' }),
      {
        includeCost: true,
        wmsOrigin: origin,
      },
    );
    expect(order.tracking).toEqual([
      { number: 'T1', url: 'https://www.fedex.com/fedextrack/?trknbr=T1' },
      { number: 'T2', url: 'https://www.fedex.com/fedextrack/?trknbr=T2' },
    ]);
    expect(order.labelCost).toBeNull();
  });

  it('shows an open order with no carrier or tracking yet', () => {
    const order = toRecentOrder(row({ status: 'Allocated', carrier: null, shipments: [] }), {
      includeCost: false,
      wmsOrigin: origin,
    });
    expect(order).toMatchObject({ carrier: null, tracking: [] });
  });
});

describe('trackingUrl', () => {
  it('knows the main carriers and nothing else', () => {
    expect(trackingUrl('FedEx', 'A B')).toBe('https://www.fedex.com/fedextrack/?trknbr=A%20B');
    expect(trackingUrl('Acme Freight', '123')).toBeNull();
    expect(trackingUrl(null, '123')).toBeNull();
  });
});
