import type { MockRequest } from './ci-mock';

const id = '00000000-0000-4000-8000-000000000001';
const workDate = '2026-04-01';
const examples: Record<string, unknown> = {
  'alert-rules': [{ id, kind: 'margin' }],
  alerts: [{ id, severity: 'warning' }],
  'alerts/unread': { count: 1 },
  notifications: [{ id, kind: 'alert' }],
  costs: [{ id, costDate: workDate }],
  'day-reviews': [{ siteId: id, workDate, status: 'open' }],
  indirect: [{ id, workDate }],
  items: [{ id, sku: 'N-1' }],
  'jobs/deleted': [{ id, number: 'J-1' }],
  'labor-classes': [{ id, code: 'D' }],
  materials: [{ id, usageDate: workDate }],
  'paid-hours': [{ id, workDate }],
  periods: [{ periodMonth: workDate, status: 'open' }],
  production: [{ id, jobId: id, workDate }],
  punches: [{ id, workDate }],
  quotes: [{ id, status: 'draft' }],
  revenue: [{ id, revenueDate: workDate }],
  services: [{ id, code: 'P' }],
  standards: [{ id, effectiveFrom: workDate }],
  targets: [{ id, metric: 'margin' }],
  views: [{ id, page: 'jobs' }],
};

export function pulseExtraMock({ url, email, init }: MockRequest): Response {
  const key = url.pathname.slice('/api/v1/'.length);
  const alias = email.split('@')[0]!;
  if (
    (init.method ?? 'GET') !== 'GET' ||
    !url.pathname.startsWith('/api/v1/') ||
    url.search ||
    !Object.hasOwn(examples, key)
  )
    throw Error('Unexpected Pulse list request');
  if (!['maya', 'daniel', 'sofia', 'hannah', 'aisha', 'lucas'].includes(alias))
    throw Error('Unexpected Pulse fixture');
  if (alias === 'lucas' && key === 'notifications') return Response.json({ data: [] });
  if (
    alias === 'lucas' ||
    (key === 'quotes' && alias === 'hannah') ||
    (key === 'jobs/deleted' && ['hannah', 'aisha'].includes(alias))
  ) {
    return Response.json({ error: { code: 'FORBIDDEN' } }, { status: 403 });
  }
  return Response.json({ data: examples[key] });
}
