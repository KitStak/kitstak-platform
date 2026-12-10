import { describe, expect, it } from 'vitest';
import type { TimelineEntryDto } from '@/server/services/crm-contracts';
import type { WmsOrderActivityDto } from '@/server/services/wms-link-contracts';
import {
  carrierLine,
  formatLabelCost,
  mergeWarehouseTimeline,
  storeOrderLabel,
  warehouseHeadline,
} from './wms-activity';

const order = (id: string, at: string, extra: Partial<WmsOrderActivityDto> = {}): WmsOrderActivityDto => ({
  id,
  code: id.toUpperCase(),
  url: `https://wms.test/orders/${id}`,
  channel: null,
  storeName: null,
  storeOrderNumber: null,
  status: 'Open',
  createdAt: at,
  shippedAt: null,
  deliveredAt: null,
  cancelledAt: null,
  at,
  carrier: null,
  service: null,
  tracking: [],
  labelCost: null,
  currency: 'USD',
  shipments: [],
  ...extra,
});

const entry = (id: string, at: string, upcoming = false): TimelineEntryDto => ({
  id,
  source: 'activity',
  kind: 'call',
  title: id,
  body: null,
  at,
  author: null,
  status: null,
  typeLabel: null,
  upcoming,
  itemId: id,
  boardId: 'b',
  relatedTo: [],
});

describe('warehouse wording', () => {
  it('names the latest event', () => {
    expect(warehouseHeadline(order('so6', 'x', { shippedAt: 'x' }))).toBe('SO6 shipped');
    expect(warehouseHeadline(order('so6', 'x', { shippedAt: 'x', deliveredAt: 'y' }))).toBe('SO6 delivered');
    expect(warehouseHeadline(order('so6', 'x', { cancelledAt: 'x' }))).toBe('SO6 cancelled');
    expect(warehouseHeadline(order('so7', 'x'))).toBe('New order SO7');
  });

  it('labels the store order', () => {
    expect(storeOrderLabel({ channel: 'Shopify', storeName: 'glow', storeOrderNumber: '#1006' })).toBe(
      'Shopify order #1006',
    );
    expect(storeOrderLabel({ channel: 'Manual', storeName: 'glow', storeOrderNumber: 'A1' })).toBe(
      'glow order A1',
    );
    expect(storeOrderLabel({ channel: null, storeName: null, storeOrderNumber: 'A1' })).toBe(
      'Store order A1',
    );
    expect(storeOrderLabel({ channel: 'Shopify', storeName: null, storeOrderNumber: null })).toBeNull();
  });

  it('keeps cents on label cost and avoids repeating the carrier', () => {
    expect(formatLabelCost(13.7)).toBe('$13.70');
    expect(carrierLine({ carrier: 'USPS', service: 'Ground Advantage' })).toBe('USPS Ground Advantage');
    expect(carrierLine({ carrier: 'UPS', service: 'UPS Ground' })).toBe('UPS Ground');
    expect(carrierLine({ carrier: null, service: null })).toBeNull();
  });
});

describe('mergeWarehouseTimeline', () => {
  it('keeps upcoming entries first and weaves orders into the history by time', () => {
    const rows = mergeWarehouseTimeline(
      [
        entry('next', '2026-12-09T12:00:00.000Z', true),
        entry('call', '2026-12-05T12:00:00.000Z'),
        entry('note', '2026-12-01T12:00:00.000Z'),
      ],
      [
        order('so7', '2026-12-06T09:00:00.000Z'),
        order('so6', '2026-12-02T16:00:00.000Z'),
        order('so1', '2026-11-20T10:00:00.000Z'),
      ],
    );
    expect(rows.map((row) => (row.type === 'crm' ? row.entry.id : row.order.id))).toEqual([
      'next',
      'so7',
      'call',
      'so6',
      'note',
      'so1',
    ]);
    expect(rows.find((row) => row.type === 'warehouse')?.key).toBe('wms:so7');
  });

  it('is the plain timeline without orders', () => {
    const entries = [entry('a', '2026-12-05T12:00:00.000Z'), entry('b', '2026-12-01T12:00:00.000Z')];
    expect(mergeWarehouseTimeline(entries, []).map((row) => row.key)).toEqual(['a', 'b']);
  });
});
