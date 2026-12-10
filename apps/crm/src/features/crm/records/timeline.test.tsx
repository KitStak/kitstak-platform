import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { TimelineEntryDto } from '@/server/services/crm-contracts';
import type { WmsOrderActivityDto } from '@/server/services/wms-link-contracts';
import { Timeline } from './timeline';

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const call: TimelineEntryDto = {
  id: 'call-1',
  source: 'activity',
  kind: 'call',
  title: 'Kickoff call',
  body: null,
  at: '2026-12-01T12:00:00.000Z',
  author: null,
  status: null,
  typeLabel: null,
  upcoming: false,
  itemId: 'call-1',
  boardId: '',
  relatedTo: [],
};

const shipped: WmsOrderActivityDto = {
  id: 'so-6',
  code: 'SO000006',
  url: 'https://wms.test/orders/so-6',
  channel: 'Shopify',
  storeName: 'glow-co',
  storeOrderNumber: '#1006',
  status: 'Shipped',
  createdAt: '2026-12-01T14:00:00.000Z',
  shippedAt: '2026-12-02T16:00:00.000Z',
  deliveredAt: null,
  cancelledAt: null,
  at: '2026-12-02T16:00:00.000Z',
  carrier: 'USPS',
  service: 'Ground Advantage',
  tracking: [{ number: '9400111', url: 'https://tools.usps.com/go/TrackConfirmAction?tLabels=9400111' }],
  labelCost: 13.7,
  currency: 'USD',
  shipments: [],
};

describe('Timeline with warehouse orders', () => {
  it('weaves the order into the history, marked as warehouse, linking to the WMS and the carrier', () => {
    act(() => root.render(<Timeline entries={[call]} orgSlug="acme" warehouse={[shipped]} />));
    const rows = [...host.querySelectorAll('ol[aria-label="Activity timeline"] > li')];
    expect(rows).toHaveLength(2);
    // Newest first: the shipment (Dec 2) before the call (Dec 1).
    expect(rows[0]?.querySelector('[data-testid="crm-timeline-wms-order"]')).not.toBeNull();
    expect(rows[1]?.textContent).toContain('Kickoff call');

    const order = host.querySelector('[data-testid="crm-timeline-wms-order"]');
    expect(order?.textContent).toContain('SO000006 shipped');
    expect(order?.textContent).toContain('Warehouse');
    expect(order?.textContent).toContain('Shopify order #1006');
    expect(order?.textContent).toContain('USPS Ground Advantage');
    expect(order?.textContent).toContain('Label $13.70');
    const link = order?.querySelector<HTMLAnchorElement>('[data-testid="crm-wms-order-link"]');
    expect(link?.href).toBe('https://wms.test/orders/so-6');
    expect(link?.target).toBe('_blank');
    const track = [...(order?.querySelectorAll<HTMLAnchorElement>('a') ?? [])].find(
      (a) => a.textContent === '9400111',
    );
    expect(track?.href).toContain('tools.usps.com');

    expect(host.querySelector('[data-testid="crm-timeline-tab-warehouse"]')?.textContent).toContain('1');
    expect(host.querySelector('[data-testid="crm-timeline-tab-all"]')?.textContent).toContain('2');
  });

  it('shows no label cost when the server left it out (no carrier cost permission) or it is null', () => {
    const withoutCost: WmsOrderActivityDto = { ...shipped };
    delete (withoutCost as { labelCost?: number | null }).labelCost;
    act(() =>
      root.render(
        <Timeline
          entries={[call]}
          orgSlug="acme"
          warehouse={[withoutCost, { ...shipped, id: 'so-9', code: 'SO000009', labelCost: null }]}
        />,
      ),
    );
    const orders = [...host.querySelectorAll('[data-testid="crm-timeline-wms-order"]')];
    expect(orders).toHaveLength(2);
    for (const order of orders) {
      expect(order.textContent).toContain('USPS Ground Advantage');
      expect(order.textContent).not.toContain('Label');
      expect(order.textContent).not.toContain('$');
    }
  });

  it('has no Warehouse filter and no warehouse rows without WMS data', () => {
    act(() => root.render(<Timeline entries={[call]} orgSlug="acme" />));
    expect(host.querySelector('[data-testid="crm-timeline-tab-warehouse"]')).toBeNull();
    expect(host.querySelector('[data-testid="crm-timeline-wms-order"]')).toBeNull();
  });
});
