import type { Read } from './ci-paired';

const list = (path: string, permission = 'pulse:read') => ({
  app: 'pulse' as const,
  path: '/api/v1/' + path,
  permission,
});

// Fixed, side-effect free GETs. The guest notification inbox must be an empty success.
export const extraPulseReads = {
  'pulse.alert-rules': list('alert-rules'),
  'pulse.alerts': list('alerts'),
  'pulse.alerts-unread': list('alerts/unread'),
  'pulse.costs': list('costs'),
  'pulse.day-reviews': list('day-reviews'),
  'pulse.indirect': list('indirect'),
  'pulse.items': list('items'),
  'pulse.jobs-deleted': list('jobs/deleted', 'job:manage'),
  'pulse.labor-classes': list('labor-classes'),
  'pulse.materials': list('materials'),
  'pulse.notifications': list('notifications', 'membership'),
  'pulse.paid-hours': list('paid-hours'),
  'pulse.periods': list('periods'),
  'pulse.production': list('production'),
  'pulse.punches': list('punches'),
  'pulse.quotes': list('quotes', 'money:read'),
  'pulse.revenue': list('revenue'),
  'pulse.services': list('services'),
  'pulse.standards': list('standards'),
  'pulse.targets': list('targets'),
  'pulse.views': list('views'),
} as const;
type Route = keyof typeof extraPulseReads;

export function extraPulseChecks(role: string): Read[] {
  if (!['owner', 'admin', 'manager', 'supervisor', 'viewer', 'none'].includes(role))
    throw new Error('Unknown Pulse role');
  return (Object.keys(extraPulseReads) as Route[]).map((route): Read => {
    const permission = extraPulseReads[route].permission;
    const allowed =
      (role !== 'none' || route === 'pulse.notifications') &&
      (permission !== 'money:read' || role !== 'supervisor') &&
      (permission !== 'job:manage' || ['owner', 'admin', 'manager'].includes(role));
    return [route, allowed ? 200 : 403];
  });
}

// The Northwind fixture can legitimately have no rows, particularly in trash.
// Check each returned row against its DTO, including non-id composite keys.
const keys: Record<Exclude<Route, 'pulse.alerts-unread'>, readonly string[]> = {
  'pulse.alert-rules': ['id', 'kind'],
  'pulse.alerts': ['id', 'severity'],
  'pulse.costs': ['id', 'costDate'],
  'pulse.day-reviews': ['siteId', 'workDate', 'status'],
  'pulse.indirect': ['id', 'workDate'],
  'pulse.items': ['id', 'sku'],
  'pulse.jobs-deleted': ['id', 'number'],
  'pulse.labor-classes': ['id', 'code'],
  'pulse.materials': ['id', 'usageDate'],
  'pulse.notifications': ['id', 'kind'],
  'pulse.paid-hours': ['id', 'workDate'],
  'pulse.periods': ['periodMonth', 'status'],
  'pulse.production': ['id', 'jobId', 'workDate'],
  'pulse.punches': ['id', 'workDate'],
  'pulse.quotes': ['id', 'status'],
  'pulse.revenue': ['id', 'revenueDate'],
  'pulse.services': ['id', 'code'],
  'pulse.standards': ['id', 'effectiveFrom'],
  'pulse.targets': ['id', 'metric'],
  'pulse.views': ['id', 'page'],
};

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function validExtraPulseRead(route: string, data: unknown, role: string): boolean {
  if (role === 'none') return route === 'pulse.notifications' && Array.isArray(data) && data.length === 0;
  if (route === 'pulse.alerts-unread')
    return (
      object(data) && typeof data.count === 'number' && Number.isSafeInteger(data.count) && data.count >= 0
    );
  if (!Object.hasOwn(keys, route) || !Array.isArray(data)) return false;
  const fields = keys[route as keyof typeof keys];
  return data.every(
    (row: unknown) =>
      object(row) && fields.every((field) => typeof row[field] === 'string' && row[field].length > 0),
  );
}
