import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { deliveryLabel, ParkedDeliveries } from './index';

const row = {
  id: 'a',
  kind: 'warehouse_bill.sent.v1',
  attempts: 5,
  reason: 'handler_failed',
  since: '2026-12-02 10:00:00.123+00',
};
const render = (parked: React.ComponentProps<typeof ParkedDeliveries>['parked']) =>
  renderToStaticMarkup(<ParkedDeliveries app="Ledger" parked={parked} portalUrl="https://portal.test" />);

it('names each kind in words', () => {
  expect(deliveryLabel('warehouse_bill.sent.v1')).toBe('Warehouse bill sent');
  expect(deliveryLabel('wms_feed.invalidated.v1')).toBe('Changes from WMS');
  expect(deliveryLabel('pm_program_changed')).toBe('Projects program changed');
  expect(deliveryLabel('')).toBe('A change from another app');
});
it('shows nothing when nothing is parked', () => {
  expect(render({ rows: [], more: false })).toBe('');
});
it('lists each update with its reason and date, and links to Portal', () => {
  const html = render({ rows: [row, { ...row, id: 'b', reason: 'invalid_contract' }], more: false });
  expect(html).toContain('Failed 5 times · Dec 2, 2026');
  expect(html).toContain('Could not be read · Dec 2, 2026');
  expect(html).toContain('href="https://portal.test/settings/organization/deliveries"');
  expect(html).not.toContain('Only the oldest');
  expect(html).not.toContain('<button');
});
it('says when there are more, and when the list could not be loaded', () => {
  expect(render({ rows: [row], more: true })).toContain('Only the oldest are listed here');
  expect(render(null)).toContain('role="alert"');
});
