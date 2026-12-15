/** Warehouse activity shaping (pure parts of services/wms-activity.ts). */
import { describe, expect, it } from 'vitest';
import { toOrderActivity, trackingUrl, wmsOrderUrl, type WmsOrderRow } from './wms-activity';

const base: WmsOrderRow = {
  version: 1,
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
  const label = (id: string, tracking: string, cost: number | string) => ({
    id,
    carrier: 'UPS',
    service: 'UPS Ground',
    tracking,
    cost,
    currency: 'USD',
    labelAt: base.at,
    shippedAt: base.at,
    deliveredAt: null,
  });

  it('rounds exact decimal rates per label before adding cents', () => {
    const order = toOrderActivity(
      { ...base, warehouse_pays: true, shipments: [label('a', '1', '1.005'), label('b', '2', '-0.005')] },
      { includeCost: true },
    );
    expect(order.shipments.map((s) => s.labelCost)).toEqual([1.01, -0.01]);
    expect(order.labelCost).toBe(1);
  });
  it('does not report a partial, unsafe or mixed-currency total', () => {
    for (const other of [
      label('b', '2', 'invalid'),
      { ...label('b', '2', 1), cost: null },
      { ...label('b', '2', 1), cost: undefined },
      label('b', '2', '99999999999999999.99'),
      { ...label('b', '2', 1), currency: 'EUR' },
    ]) {
      const order = toOrderActivity(
        { ...base, warehouse_pays: true, shipments: [label('a', '1', '1.005'), other] },
        { includeCost: true },
      );
      expect(order.labelCost).toBeNull();
      expect(order.shipments[0]?.labelCost).toBe(1.01);
      expect(order.shipments[1]?.labelCost).toBe(other.currency === 'EUR' ? 1 : null);
    }
  });
  it('takes carrier, service and tracking from the labels and sums their carrier rate when the warehouse pays', () => {
    const dto = toOrderActivity(
      {
        ...base,
        warehouse_pays: true,
        shipments: [label('l1', '1Z1', 8.35), label('l2', '1Z2', '5.35'), label('l3', '1Z1', 0)],
      },
      { includeCost: true },
    );
    expect(dto.carrier).toBe('UPS');
    expect(dto.service).toBe('UPS Ground');
    expect(dto.labelCost).toBe(13.7);
    expect(dto.shipments.map((s) => s.labelCost)).toEqual([8.35, 5.35, 0]);
    expect(dto.tracking.map((entry) => entry.number)).toEqual(['1Z1', '1Z2']);
    expect(dto.tracking[0]?.url).toContain('ups.com');
    expect(dto.url).toBe(wmsOrderUrl('so-6'));
  });

  it('gives no label cost when someone else pays for the shipping', () => {
    const dto = toOrderActivity(
      { ...base, warehouse_pays: false, shipments: [label('l1', '1Z1', 20)] },
      { includeCost: true },
    );
    expect(dto.labelCost).toBeNull();
    expect(dto.shipments[0]?.labelCost).toBeNull();
    expect(dto.tracking.map((entry) => entry.number)).toEqual(['1Z1']);
  });

  it('leaves the cost keys out entirely without the carrier cost permission', () => {
    const dto = toOrderActivity({ ...base, warehouse_pays: true, shipments: [label('l1', '1Z1', 8.35)] });
    expect('labelCost' in dto).toBe(false);
    expect(dto.shipments).toHaveLength(1);
    expect('labelCost' in (dto.shipments[0] ?? {})).toBe(false);
    expect(JSON.stringify(dto)).not.toContain('8.35');
  });

  it('falls back to the order’s own tracking numbers when it has no label (imported as shipped)', () => {
    const dto = toOrderActivity(
      {
        ...base,
        carrier: 'USPS',
        tracking_number: '9400111',
        tracking_numbers: ['9400111', '9400222'],
        warehouse_pays: true,
      },
      { includeCost: true },
    );
    expect(dto.labelCost).toBeNull();
    expect(dto.tracking).toEqual([
      { number: '9400111', url: 'https://tools.usps.com/go/TrackConfirmAction?tLabels=9400111' },
      { number: '9400222', url: 'https://tools.usps.com/go/TrackConfirmAction?tLabels=9400222' },
    ]);
  });

  it('reads JSON text and drops blank values', () => {
    const dto = toOrderActivity(
      {
        ...base,
        store_order_number: '  ',
        shipments: JSON.stringify([{ id: 'l1', carrier: 'DHL', service: '', tracking: ' ', cost: 3 }]),
      },
      { includeCost: true },
    );
    expect(dto.storeOrderNumber).toBeNull();
    expect(dto.shipments).toEqual([]);
    expect(dto.labelCost).toBeNull();
  });
});
