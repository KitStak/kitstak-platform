import type { Read } from './ci-paired';

const get = (path: string, permission = 'pulse:read') => ({
  app: 'pulse' as const,
  path: '/api/v1/' + path,
  permission,
});

// Static GET manifest. Month endpoints deliberately use the same closed calendar range on both sides.
export const pulseRecordReads = {
  'pulse.activity': get('activity'),
  'pulse.alert-counts': get('alerts/counts'),
  'pulse.client': get('clients/:id'),
  'pulse.code-suggestion': get('clients/code-suggestion?name=Northwind', 'job:manage'),
  'pulse.shared-customers': get('clients/shared-customers', 'job:manage'),
  'pulse.goals': get('goals/board'),
  'pulse.onboarding': get('import/onboarding'),
  'pulse.sample': get('import/sample'),
  'pulse.job-days': get('jobs/:id/days'),
  'pulse.job-plans': get('jobs/:id/plans'),
  'pulse.job-prices': get('jobs/:id/prices'),
  'pulse.job-attention': get('jobs/attention'),
  'pulse.job-counts': get('jobs/counts'),
  'pulse.labor-summary': get('labor/summary'),
  'pulse.overhead': get('overhead'),
  'pulse.pace-board': get('pace-board'),
  'pulse.period-board': get('periods/board'),
  'pulse.period-events': get('periods/events'),
  'pulse.period-detail': get('periods/2026-04/detail'),
  'pulse.period-checklist': get('periods/2026-04/checklist'),
  'pulse.profit': get('profit'),
  'pulse.profit-entries': get('profit/entries'),
  'pulse.profit-facts': get('profit/facts'),
  'pulse.profit-pivot': get('profit/pivot'),
  'pulse.profit-trend': get('profit/trend'),
  'pulse.quote': get('quotes/:id', 'money:read'),
  'pulse.quote-from-job': get('quotes/from-job?job=:id', 'money:read'),
  'pulse.quote-setup': get('quotes/setup', 'money:read'),
  'pulse.quote-similar': get('quotes/similar?jobType=:id', 'money:read'),
  'pulse.report-runs': get('reports/runs'),
  'pulse.report-schedules': get('reports/schedules'),
  'pulse.review-queue': get('review-queue'),
  'pulse.search': get('search?q=Northwind'),
  'pulse.service': get('services/:id'),
  'pulse.service-entries': get('service-entries'),
  'pulse.suggest-all': get('standards/suggest-all'),
  'pulse.summary': get('summary'),
} as const;
type Route = keyof typeof pulseRecordReads;
const routes = Object.keys(pulseRecordReads) as Route[];
const fixtures = {
  'pulse.client': ['missingRecordId'],
  'pulse.service': ['missingRecordId'],
  'pulse.quote': ['missingRecordId'],
  'pulse.quote-similar': ['missingRecordId'],
  'pulse.quote-from-job': ['jobId', 'missingJobId'],
  'pulse.job-days': ['jobId', 'missingJobId'],
  'pulse.job-plans': ['jobId', 'missingJobId'],
  'pulse.job-prices': ['jobId', 'missingJobId'],
} as const;

export function pulseRecordChecks(role: string): Read[] {
  if (!['owner', 'admin', 'manager', 'supervisor', 'viewer', 'none'].includes(role))
    throw Error('Unknown Pulse role');
  const result: Read[] = [];
  for (const route of routes) {
    const permission = pulseRecordReads[route].permission;
    const denied =
      role === 'none' ||
      (permission === 'money:read' && role === 'supervisor') ||
      (permission === 'job:manage' && (role === 'supervisor' || role === 'viewer'));
    if (Object.hasOwn(fixtures, route)) {
      for (const key of fixtures[route as keyof typeof fixtures]) {
        // Similar jobs is a filtered list, so an absent job type yields no matches.
        const absent = key !== 'jobId' && route !== 'pulse.quote-similar';
        result.push([route, denied ? 403 : absent ? 404 : 200, key]);
      }
    } else result.push([route, denied ? 403 : 200]);
  }
  return result;
}

type Row = Record<string, unknown>;
const row = (v: unknown): v is Row => v !== null && typeof v === 'object' && !Array.isArray(v);
const strings = (v: Row, ...keys: string[]) => keys.every((k) => typeof v[k] === 'string' && v[k].length > 0);
const counts = (v: Row, ...keys: string[]) =>
  keys.every((k) => typeof v[k] === 'number' && Number.isSafeInteger(v[k]) && v[k] >= 0);
const lists = (v: Row, ...keys: string[]) => keys.every((k) => Array.isArray(v[k]));
const records = (v: unknown, valid: (record: Row) => boolean) =>
  Array.isArray(v) && v.every((r) => row(r) && valid(r));
const sample = (v: unknown) =>
  row(v) && typeof v.loaded === 'boolean' && counts(v, 'jobs', 'clients', 'entries');
const price = ['unitPrice', 'billRateCents', 'materialCostPerUnit'];
const planMoney = ['revenueCents', 'laborCents', 'setupCents', 'materialCents', 'otherCents', 'sharedCents'];
const profitMoney = ['revenueCents', 'costCents', 'profitCents', 'marginBp'];
const profitTotals = [
  ...profitMoney,
  'marginBeforeSharedBp',
  'laborPctBp',
  'billedCents',
  'baseRevenueCents',
  'vasRevenueCents',
  'otherRevenueCents',
  'laborCents',
  'materialCents',
  'otherCents',
  'sharedCents',
];

export function validPulseRecordRead(route: string, data: unknown, role: string, id?: string): boolean {
  if (!Object.hasOwn(pulseRecordReads, route) || role === 'none') return false;
  const hidden = role === 'supervisor';
  const money = (r: Row, fields: string[]) =>
    fields.every(
      (key) =>
        r[key] === null ||
        (!hidden &&
          (Number.isFinite(r[key]) ||
            (!key.endsWith('Cents') &&
              !key.endsWith('Bp') &&
              typeof r[key] === 'string' &&
              /^-?\d+(?:\.\d+)?$/.test(r[key])))),
    );
  const plan = (v: unknown, kind: string) =>
    v === null ||
    (row(v) &&
      v.plan === kind &&
      v.moneyHidden === hidden &&
      v.jobId === id &&
      strings(v, 'id', 'jobId') &&
      money(v, planMoney) &&
      records(v.lines, (l) => money(l, ['amountCents', 'unitAmount'])));
  const profit = (v: unknown) => row(v) && money(v, profitTotals);
  switch (route) {
    case 'pulse.job-prices':
      return (
        !!id && records(data, (r) => r.jobId === id && strings(r, 'id', 'effectiveFrom') && money(r, price))
      );
    case 'pulse.job-attention':
      return records(data, (r) => strings(r, 'id', 'number') && r.moneyHidden === hidden && money(r, price));
    case 'pulse.profit-facts':
      return records(data, (r) => strings(r, 'workDate', 'kind') && money(r, ['amountCents']));
    case 'pulse.profit-trend':
      return records(data, (r) => strings(r, 'bucket') && money(r, profitMoney));
    case 'pulse.service-entries':
      return records(
        data,
        (r) =>
          strings(r, 'id', 'workDate', 'vasServiceId') && r.moneyHidden === hidden && money(r, ['unitPrice']),
      );
    case 'pulse.shared-customers':
      return records(data, (r) => strings(r, 'id', 'name'));
    case 'pulse.period-events':
      return records(data, (r) => strings(r, 'id', 'at', 'action'));
    case 'pulse.quote-similar':
      return Array.isArray(data) && data.length === 0;
    case 'pulse.report-runs':
    case 'pulse.report-schedules':
      return records(data, (r) => strings(r, 'id', 'report'));
    case 'pulse.review-queue':
      return records(data, (r) => strings(r, 'siteId', 'date', 'status') && lists(r, 'flags'));
    case 'pulse.search':
      return records(data, (r) => strings(r, 'id', 'type', 'href'));
    case 'pulse.suggest-all':
      return records(data, (r) => strings(r, 'jobTypeId', 'jobTypeName'));
  }
  if (!row(data)) return false;
  switch (route) {
    case 'pulse.activity':
      return (
        records(data.items, (r) => strings(r, 'id', 'verb')) &&
        (data.nextCursor === null || typeof data.nextCursor === 'string')
      );
    case 'pulse.alert-counts':
      return counts(data, 'open', 'snoozed', 'resolved', 'dismissed', 'mine');
    case 'pulse.job-counts':
      return counts(data, 'losing', 'at_risk', 'heads_up', 'on_track', 'no_data', 'none');
    case 'pulse.code-suggestion':
      return strings(data, 'code');
    case 'pulse.goals':
      return (
        strings(data, 'month', 'today') && lists(data, 'trendMonths', 'rows') && data.moneyHidden === hidden
      );
    case 'pulse.sample':
      return sample(data);
    case 'pulse.onboarding':
      return sample(data.sample) && counts(data, 'done') && row(data.steps);
    case 'pulse.job-days':
    case 'pulse.profit':
      return (
        data.by === (route === 'pulse.job-days' ? 'day' : 'job') &&
        strings(data, 'from', 'to') &&
        data.moneyHidden === hidden &&
        profit(data.total) &&
        records(data.rows, profit)
      );
    case 'pulse.job-plans':
      return !!id && plan(data.quote, 'quote') && plan(data.budget, 'budget');
    case 'pulse.labor-summary':
      return lists(data, 'byDay', 'byClass', 'byReason') && data.moneyHidden === hidden;
    case 'pulse.overhead':
      return (
        lists(data, 'months', 'categories') &&
        data.moneyHidden === hidden &&
        money(data, ['totalCents', 'averageCents'])
      );
    case 'pulse.pace-board':
      return lists(data, 'byJob', 'byClass', 'byDay') && strings(data, 'from', 'to');
    case 'pulse.period-board':
      return lists(data, 'months') && typeof data.canClose === 'boolean' && data.moneyHidden === hidden;
    case 'pulse.period-detail':
      return (
        data.periodMonth === '2026-04-01' &&
        lists(data, 'items', 'locks') &&
        data.moneyHidden === hidden &&
        money(data, profitMoney) &&
        typeof data.ready === 'boolean'
      );
    case 'pulse.period-checklist':
      return (
        data.periodMonth === '2026-04-01' &&
        counts(data, 'entriesNeedingRate', 'daysNotReviewed') &&
        money(data, ['payrollGapCents']) &&
        typeof data.ready === 'boolean'
      );
    case 'pulse.profit-entries':
      return (
        records(data.rows, (r) => strings(r, 'workDate', 'kind') && money(r, ['amountCents'])) &&
        typeof data.truncated === 'boolean' &&
        data.moneyHidden === hidden
      );
    case 'pulse.profit-pivot':
      return lists(data, 'rows', 'cols') && row(data.cells) && data.moneyHidden === hidden;
    case 'pulse.quote-from-job':
      return (
        !!id && data.jobId === id && strings(data, 'jobNumber') && row(data.inputs) && lists(data, 'notes')
      );
    case 'pulse.quote-setup':
      return (
        lists(data, 'clients', 'jobTypes', 'laborClasses', 'services') &&
        row(data.defaults) &&
        typeof data.hasRate === 'boolean'
      );
    case 'pulse.summary':
      return (
        counts(data, 'openJobs', 'atRisk', 'losing') &&
        strings(data, 'from', 'to') &&
        data.moneyHidden === hidden
      );
    default:
      return false;
  }
}

// Minimal examples for the protocol mock. The role/status oracle is maintained separately.
export function mockPulseRecord(route: string, role: string, id?: string): unknown {
  const moneyHidden = role === 'supervisor';
  const amount = moneyHidden ? null : 100;
  const amounts = (fields: string[]) => Object.fromEntries(fields.map((k) => [k, amount]));
  const from = '2026-04-01',
    to = '2026-04-30';
  const state = { loaded: false, jobs: 0, clients: 0, entries: 0 };
  switch (route) {
    case 'pulse.activity':
      return { items: [{ id: 'a', verb: 'job.created' }], nextCursor: null };
    case 'pulse.alert-counts':
      return { open: 2, snoozed: 1, resolved: 0, dismissed: 0, mine: 1 };
    case 'pulse.job-counts':
      return { losing: 1, at_risk: 0, heads_up: 0, on_track: 1, no_data: 0, none: 0 };
    case 'pulse.code-suggestion':
      return { code: 'NW' };
    case 'pulse.shared-customers':
      return [{ id: 'c', name: 'NW' }];
    case 'pulse.goals':
      return { month: from, today: from, trendMonths: [], rows: [], moneyHidden };
    case 'pulse.sample':
      return state;
    case 'pulse.onboarding':
      return { sample: state, done: 0, steps: {} };
    case 'pulse.job-days':
    case 'pulse.profit':
      return {
        by: route === 'pulse.job-days' ? 'day' : 'job',
        from,
        to,
        moneyHidden,
        total: amounts(profitTotals),
        rows: [amounts(profitTotals)],
      };
    case 'pulse.job-prices':
      return [{ id: 'p', jobId: id, effectiveFrom: from, ...amounts(price) }];
    case 'pulse.job-plans':
      return {
        quote: { id: 'q', jobId: id, plan: 'quote', lines: [], moneyHidden, ...amounts(planMoney) },
        budget: null,
      };
    case 'pulse.job-attention':
      return [{ id: 'j', number: 'J-1', moneyHidden, ...amounts(price) }];
    case 'pulse.labor-summary':
      return { byDay: [], byClass: [], byReason: [], moneyHidden };
    case 'pulse.overhead':
      return { months: [], categories: [], totalCents: amount, averageCents: amount, moneyHidden };
    case 'pulse.pace-board':
      return { from, to, byJob: [], byClass: [], byDay: [] };
    case 'pulse.period-board':
      return { months: [], canClose: false, moneyHidden };
    case 'pulse.period-events':
      return [{ id: 'e', at: from, action: 'closed' }];
    case 'pulse.period-detail':
      return { periodMonth: from, items: [], locks: [], ready: true, moneyHidden, ...amounts(profitMoney) };
    case 'pulse.period-checklist':
      return {
        periodMonth: from,
        payrollGapCents: amount,
        entriesNeedingRate: 0,
        daysNotReviewed: 0,
        ready: true,
      };
    case 'pulse.profit-entries':
      return { rows: [], truncated: false, moneyHidden };
    case 'pulse.profit-pivot':
      return { rows: [], cols: [], cells: {}, moneyHidden };
    case 'pulse.profit-facts':
      return [{ kind: 'labor', workDate: from, amountCents: amount }];
    case 'pulse.profit-trend':
      return [{ bucket: from, ...amounts(profitMoney) }];
    case 'pulse.quote-from-job':
      return { jobId: id, jobNumber: 'J-1', inputs: {}, notes: [] };
    case 'pulse.quote-setup':
      return { clients: [], jobTypes: [], laborClasses: [], services: [], defaults: {}, hasRate: false };
    case 'pulse.quote-similar':
      return [];
    case 'pulse.report-runs':
    case 'pulse.report-schedules':
      return [{ id: 'r', report: 'summary' }];
    case 'pulse.review-queue':
      return [{ siteId: 's', date: from, status: 'open', flags: [] }];
    case 'pulse.search':
      return [{ id: 'j', type: 'job', href: '/jobs/j' }];
    case 'pulse.service-entries':
      return [{ id: 's', vasServiceId: 'v', workDate: from, moneyHidden, unitPrice: amount }];
    case 'pulse.suggest-all':
      return [{ jobTypeId: 't', jobTypeName: 'Packing' }];
    case 'pulse.summary':
      return { openJobs: 1, atRisk: 0, losing: 0, from, to, moneyHidden };
    default:
      throw Error('No successful Pulse record fixture for ' + route);
  }
}
