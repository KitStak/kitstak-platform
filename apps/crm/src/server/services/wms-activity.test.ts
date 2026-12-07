/** Warehouse activity shaping (pure parts of services/wms-activity.ts). */
import { describe, expect, it } from 'vitest';
import { toOrderActivity, trackingUrl, wmsOrderUrl, type WmsOrderRow } from './wms-activity';

const base: WmsOrderRow = {
  id: 'so-6',
  code: 'SO000006',
  channel: 'Shopify',
  store_name: 'glow-co',
  store_order_number: '#1006',
  status: 'Shipped',
  created_at: '2026-12-01T14:00:00.000Z',
  shipped_at: '2026-12-02T16:00:00.000Z',
  delivered_at: null,
  cancelled_at: null,
  at: '2026-12-02T16:00:00.000Z',
  carrier: null,
  shipping_service: null,
  tracking_number: null,
  tracking_numbers: null,
  shipments: [],
};

describe('trackingUrl', () => {
  it('builds the carrier page for known carriers, like the WMS Track action', () => {
    expect(trackingUrl('USPS', '9400 1')).toBe(
      'https://tools.usps.com/go/TrackConfirmAction?tLabels=9400%201',
    );
    expect(trackingUrl('FedEx', '123')).toBe('https://www.fedex.com/fedextrack/?trknbr=123');
    expect(trackingUrl('On Trac', '1')).toBe('https://www.ontrac.com/tracking/?number=1');
  });

  it('gives no link for unknown carriers or missing parts', () => {
    expect(trackingUrl('LaserShip', '1')).toBeNull();
    expect(trackingUrl(null, '1')).toBeNull();
    expect(trackingUrl('UPS', '')).toBeNull();
  });
});

describe('toOrderActivity', () => {
  it('takes carrier, service and tracking from the active labels and sums their cost', () => {
    const dto = toOrderActivity({
      ...base,
      shipments: [
        {
          id: 'l1',
          carrier: 'UPS',
          service: 'UPS Ground',
          tracking: '1Z1',
          cost: 8.35,
          currency: 'USD',
          labelAt: base.at,
          shippedAt: base.at,
          deliveredAt: null,
        },
        {
          id: 'l2',
          carrier: 'UPS',
          service: 'UPS Ground',
          tracking: '1Z2',
          cost: '5.35',
          currency: 'USD',
          labelAt: base.at,
          shippedAt: null,
          deliveredAt: null,
        },
        {
          id: 'l3',
          carrier: 'UPS',
          service: 'UPS Ground',
          tracking: '1Z1',
          cost: 0,
          currency: 'USD',
          labelAt: base.at,
          shippedAt: null,
          deliveredAt: null,
        },
      ],
    });
    expect(dto.carrier).toBe('UPS');
    expect(dto.service).toBe('UPS Ground');
    expect(dto.labelCost).toBe(13.7);
    expect(dto.tracking.map((entry) => entry.number)).toEqual(['1Z1', '1Z2']);
    expect(dto.tracking[0]?.url).toContain('ups.com');
    expect(dto.url).toBe(wmsOrderUrl('so-6'));
  });

  it('falls back to the order’s own tracking numbers when it has no label (imported as shipped)', () => {
    const dto = toOrderActivity({
      ...base,
      carrier: 'USPS',
      tracking_number: '9400111',
      tracking_numbers: ['9400111', '9400222'],
    });
    expect(dto.labelCost).toBeNull();
    expect(dto.tracking).toEqual([
      { number: '9400111', url: 'https://tools.usps.com/go/TrackConfirmAction?tLabels=9400111' },
      { number: '9400222', url: 'https://tools.usps.com/go/TrackConfirmAction?tLabels=9400222' },
    ]);
  });

  it('reads JSON text and drops blank values', () => {
    const dto = toOrderActivity({
      ...base,
      store_order_number: '  ',
      shipments: JSON.stringify([{ id: 'l1', carrier: 'DHL', service: '', tracking: ' ', cost: 3 }]),
    });
    expect(dto.storeOrderNumber).toBeNull();
    expect(dto.shipments).toEqual([]);
    expect(dto.labelCost).toBeNull();
  });
});
