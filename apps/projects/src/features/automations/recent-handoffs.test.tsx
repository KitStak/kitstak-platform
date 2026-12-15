import { renderToStaticMarkup } from 'react-dom/server';
import { it, expect } from 'vitest';
import { RecentHandoffs, type Handoff } from './recent-handoffs';

it('shows owner handoffs and relevant next steps without exposing them to other viewers', () => {
  const kinds: Handoff['kind'][] = [
    'work_order.released.v1',
    'inventory.received.v1',
    'time_entry.approved.v1',
    'invoice.paid.v1',
  ];
  const items = kinds.map((kind, i) => ({
    id: String(i),
    kind,
    text: 'Test ' + i,
    occurredAt: '2026-12-14T12:00:00Z',
  }));
  const render = (canView: boolean, showRecipes = true) =>
    renderToStaticMarkup(<RecentHandoffs items={items} canView={canView} showRecipes={showRecipes} />);
  expect(render(false)).toBe('');
  const html = render(true);
  for (const value of [
    'Test 0',
    'Test 1',
    'Test 2',
    'Test 3',
    'WMS',
    'Ledger',
    'Crew',
    '/programs/today',
    '#cross-app-active-title',
    'unassigned time',
    '/projects',
    'program charges',
    'href="/programs"',
  ])
    expect(html).toContain(value);
  expect(render(true, false)).not.toContain('#cross-app-active-title');
});
