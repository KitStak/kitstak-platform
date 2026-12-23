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
  // Bridge scope: ledger.customer.balance + projects.linked, each checked per person on the server.
  'pulse.client-panel': get('clients/:id/panel', 'money:read'),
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
  'pulse.bridge': get('company-bridge'),
  'pulse.explain-profit': get('explain?metric=profit&job=:id'),
  'pulse.import-history': get('import', 'pulse:read'),
  'pulse.import-presets': get('import/presets?stream=production', 'pulse:read'),
  'pulse.jobs-by-customer': get('jobs/by-link?type=core_customer&id=:id'),
  'pulse.rate-for-entry': get('labor-rates/for-entry'),
  'pulse.log-grid': get('log'),
  'pulse.previous-crew': get('log/previous-crew?date=2026-04-15', 'production:log'),
  'pulse.programs': get('programs'),
  'pulse.program-count': get('programs/count'),
  'pulse.program-availability': get('programs/availability'),
  'pulse.job-program': get('jobs/:id/program'),
  'pulse.job-shipments': get('jobs/:id/shipments'),
  'pulse.job-tasks': get('jobs/:id/tasks'),
  'pulse.job-task-costs': get('jobs/:id/tasks/costs'),
  'pulse.suggest-pace': get('standards/suggest?jobType=:id'),
  // These are JSON reads. CSV and HTML versions create an export audit entry.
  // Use the default month-to-date range. Northwind is seeded relative to today,
  // so a month boundary may produce zero rows. Populated protocol cases below
  // exercise redaction independently of the running fixture's calendar.
  'pulse.report.job-profit': get('reports/job-profit', 'pulse:read'),
  'pulse.report.profit-by-client': get('reports/profit-by-client', 'pulse:read'),
  'pulse.report.profit-by-job-type': get('reports/profit-by-job-type', 'pulse:read'),
  'pulse.report.profit-by-service': get('reports/profit-by-service', 'pulse:read'),
  'pulse.report.profit-by-site': get('reports/profit-by-site', 'pulse:read'),
  'pulse.report.monthly-profit-and-loss': get('reports/monthly-profit-and-loss', 'pulse:read'),
  'pulse.report.cost-to-serve': get('reports/cost-to-serve', 'pulse:read'),
  'pulse.report.plan-vs-actual': get('reports/plan-vs-actual', 'pulse:read'),
  'pulse.report.quote-vs-actual': get('reports/quote-vs-actual', 'pulse:read'),
  'pulse.report.open-jobs-at-risk': get('reports/open-jobs-at-risk', 'pulse:read'),
  'pulse.report.why-profit-changed': get('reports/why-profit-changed', 'pulse:read'),
  'pulse.report.pace-vs-target': get('reports/pace-vs-target', 'pulse:read'),
  'pulse.report.labor-summary': get('reports/labor-summary', 'pulse:read'),
  'pulse.report.paid-time-not-on-any-job': get('reports/paid-time-not-on-any-job', 'pulse:read'),
  'pulse.report.material-and-scrap': get('reports/material-and-scrap', 'pulse:read'),
  'pulse.report.daily-production-log': get('reports/daily-production-log', 'pulse:read'),
  'pulse.report.ready-to-bill': get('reports/ready-to-bill', 'pulse:read'),
  'pulse.report.month-close-pack': get('reports/month-close-pack', 'pulse:read'),
  'pulse.report.audit-log': get('reports/audit-log', 'pulse:read'),
} as const;
type Route = keyof typeof pulseRecordReads;
const routes = Object.keys(pulseRecordReads) as Route[];
const fixtures = {
  'pulse.jobs-by-customer': ['missingRecordId'],
  'pulse.suggest-pace': ['missingRecordId'],
  'pulse.explain-profit': ['jobId', 'missingJobId'],
  'pulse.job-program': ['jobId', 'missingJobId'],
  'pulse.job-shipments': ['jobId', 'missingJobId'],
  'pulse.job-tasks': ['jobId', 'missingJobId'],
  'pulse.job-task-costs': ['jobId', 'missingJobId'],
  'pulse.client': ['missingRecordId'],
  'pulse.client-panel': ['missingRecordId'],
  'pulse.service': ['missingRecordId'],
  'pulse.quote': ['missingRecordId'],
  'pulse.quote-similar': ['missingRecordId'],
  'pulse.quote-from-job': ['jobId', 'missingJobId'],
  'pulse.job-days': ['jobId', 'missingJobId'],
  'pulse.job-plans': ['jobId', 'missingJobId'],
  'pulse.job-prices': ['jobId', 'missingJobId'],
} as const;

// The fileRoute gate is pulse:read for every report. buildReport additionally
// requires money:read for all but these four reports. The seeded viewer has
// the money add-on, while the supervisor must receive blank money cells.
// Both import endpoints similarly apply a stream grant after pulse:read.
const reportPrefix = 'pulse.report.';
const maskedReports = new Set<Route>([
  'pulse.report.audit-log',
  'pulse.report.daily-production-log',
  'pulse.report.pace-vs-target',
  'pulse.report.paid-time-not-on-any-job',
]);

export function pulseRecordChecks(role: string): Read[] {
  if (!['owner', 'admin', 'manager', 'supervisor', 'viewer', 'none'].includes(role))
    throw Error('Unknown Pulse role');
  const result: Read[] = [];
  for (const route of routes) {
    const permission = pulseRecordReads[route].permission;
    const denied =
      role === 'none' ||
      (role === 'viewer' &&
        (permission === 'production:log' ||
          route === 'pulse.import-history' ||
          route === 'pulse.import-presets')) ||
      (role === 'supervisor' &&
        (permission === 'money:read' || (route.startsWith(reportPrefix) && !maskedReports.has(route)))) ||
      (permission === 'job:manage' && (role === 'supervisor' || role === 'viewer'));
    if (Object.hasOwn(fixtures, route)) {
      for (const key of fixtures[route as keyof typeof fixtures]) {
        // Filters return an empty result for an unknown ID. Record reads return 404.
        const absent =
          key !== 'jobId' &&
          !['pulse.quote-similar', 'pulse.jobs-by-customer', 'pulse.suggest-pace'].includes(route);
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

const bridgeMoney = [
  'workProfitCents',
  'sharedGapCents',
  'missingCostCents',
  'companyCostCents',
  'overheadAbsorbedCents',
  'overheadGapCents',
  'companyProfitCents',
  'indirectCents',
  'sharedAppliedCents',
  'paidCents',
  'grossPayCents',
  'payrollGapCents',
];
const reportCell = (value: unknown) => value === null || typeof value === 'string' || Number.isFinite(value);

function validReportChart(chart: unknown, hidden: boolean) {
  if (chart === null) return true;
  if (!row(chart)) return false;
  const axis = (format: unknown) =>
    format === 'hours' || format === 'percent' || format === 'number' || (!hidden && format === 'money');
  const series = (items: unknown) =>
    records(
      items,
      (item) =>
        strings(item, 'id', 'label') &&
        Array.isArray(item.values) &&
        item.values.every((value) => value === null || Number.isFinite(value)),
    );
  if (!axis(chart.format) || !series(chart.series)) return false;
  // Combo charts have a second unit. A safe primary axis does not authorize
  // showing currency on the line axis, including under a different series name.
  if (chart.lines !== undefined && (!axis(chart.lineFormat) || !series(chart.lines))) return false;
  if (chart.lineFormat !== undefined && !axis(chart.lineFormat)) return false;
  return chart.start === undefined || (row(chart.start) && Number.isFinite(chart.start.value));
}

function validReport(slug: string, data: Row, hidden: boolean) {
  if (
    data.slug !== slug ||
    !strings(data, 'name', 'generatedAt', 'from', 'to') ||
    data.moneyHidden !== hidden ||
    !Array.isArray(data.columns) ||
    !data.columns.length
  )
    return false;
  const known = new Set<string>();
  const sensitive = new Set<string>();
  for (const column of data.columns) {
    if (
      !row(column) ||
      typeof column.key !== 'string' ||
      !strings(column, 'key', 'label', 'kind') ||
      known.has(column.key)
    )
      return false;
    known.add(column.key);
    if (column.money === true || column.kind === 'money') sensitive.add(column.key);
  }
  // Pin these fields independently of the producer's money annotations.
  if (slug === 'audit-log' && (!sensitive.has('before') || !sensitive.has('after'))) return false;
  if (slug === 'paid-time-not-on-any-job' && !sensitive.has('missing_cost')) return false;
  const cells = (v: unknown) =>
    row(v) &&
    Object.entries(v).every(([key, value]) => known.has(key) && reportCell(value)) &&
    (!hidden || [...sensitive].every((k) => v[k] === null));
  return (
    records(data.rows, (r) => strings(r, 'id') && cells(r.cells)) &&
    (data.total === null || cells(data.total)) &&
    records(
      data.summary,
      (r) =>
        strings(r, 'kind', 'label') &&
        reportCell(r.value) &&
        (!hidden || r.kind !== 'money' || r.value === null),
    ) &&
    validReportChart(data.chart, hidden) &&
    (!hidden ||
      (data.invoiceLink === null &&
        (data.aside === null || (row(data.aside) && data.aside.valueCents === null))))
  );
}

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
    case 'pulse.previous-crew':
      return records(data, (r) => strings(r, 'jobId', 'workDate') && lists(r, 'lines'));
    case 'pulse.jobs-by-customer':
      return Array.isArray(data) && data.length === 0;
    case 'pulse.import-presets':
      return records(data, (r) => strings(r, 'id', 'name') && r.stream === 'production');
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
  if (route.startsWith(reportPrefix)) return validReport(route.slice(reportPrefix.length), data, hidden);
  switch (route) {
    case 'pulse.bridge':
      return (
        strings(data, 'from', 'to', 'directHours') &&
        data.moneyHidden === hidden &&
        money(data, bridgeMoney) &&
        records(data.companyCostParts, (r) => money(r, ['monthCostCents', 'countedCents']))
      );
    case 'pulse.explain-profit':
      return (
        data.metric === 'profit' &&
        strings(data, 'formula', 'title') &&
        data.moneyHidden === hidden &&
        Array.isArray(data.lines) &&
        data.lines.length > 0 &&
        records(data.lines, (r) => strings(r, 'label', 'unit') && (!hidden || r.value === null)) &&
        (!hidden || (Array.isArray(data.links) && data.links.length === 0))
      );
    case 'pulse.import-history': {
      const allowed = (r: Record<string, unknown>) =>
        strings(r, 'stream') &&
        (!hidden || ['indirect_time', 'materials', 'production', 'time_punches'].includes(String(r.stream)));
      return (
        records(data.batches, (r) => strings(r, 'id') && allowed(r)) &&
        Array.isArray(data.streams) &&
        data.streams.length > 0 &&
        records(data.streams, allowed)
      );
    }
    case 'pulse.rate-for-entry':
      return (
        typeof data.found === 'boolean' &&
        strings(data, 'source') &&
        money(data, ['rateCents', 'overtimeRateCents'])
      );
    case 'pulse.log-grid':
      return (
        strings(data, 'siteId', 'date') &&
        lists(data, 'rows', 'paid', 'indirect') &&
        row(data.totals) &&
        typeof data.canEdit === 'boolean'
      );
    case 'pulse.programs':
      return (
        lists(data, 'programs', 'notTracked') &&
        typeof data.available === 'boolean' &&
        data.moneyHidden === hidden &&
        row(data.totals) &&
        money(data.totals, profitMoney)
      );
    case 'pulse.program-count':
      return counts(data, 'count');
    case 'pulse.program-availability':
      return typeof data.available === 'boolean' && typeof data.readOnly === 'boolean';
    case 'pulse.job-program':
      return (
        !!id &&
        data.jobId === id &&
        data.moneyHidden === hidden &&
        lists(data, 'blocks') &&
        typeof data.available === 'boolean'
      );
    case 'pulse.job-shipments':
      return (
        typeof data.linked === 'boolean' &&
        data.moneyHidden === hidden &&
        records(data.rows, (r) => strings(r, 'orderId') && money(r, ['labelCents']))
      );
    case 'pulse.job-tasks':
      return (
        typeof data.hasProject === 'boolean' &&
        records(data.tasks, (r) => strings(r, 'id', 'title') && typeof r.done === 'boolean')
      );
    case 'pulse.job-task-costs':
      return (
        typeof data.hasProject === 'boolean' &&
        data.moneyHidden === hidden &&
        counts(data, 'untaggedEntries') &&
        records(data.rows, (r) => money(r, ['laborCostCents', 'sharePct']))
      );
    case 'pulse.suggest-pace':
      return (
        data.days === 0 && data.jobs === 0 && data.median === null && data.low === null && data.high === null
      );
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
  if (route.startsWith(reportPrefix)) {
    const slug = route.slice(reportPrefix.length);
    const fields = slug === 'audit-log' ? ['before', 'after'] : ['missing_cost'];
    const cells = amounts(fields);
    return {
      slug,
      name: 'Report',
      from,
      to,
      moneyHidden,
      generatedAt: from,
      columns: fields.map((key) => ({
        key,
        label: key,
        kind: slug === 'audit-log' ? 'text' : 'money',
        money: true,
      })),
      rows: [{ id: 'r', cells }],
      total: cells,
      summary: [{ label: 'Cost', kind: 'money', value: amount }],
      invoiceLink: null,
      chart: null,
      aside: null,
    };
  }
  switch (route) {
    case 'pulse.bridge':
      return {
        from,
        to,
        directHours: '12.00',
        moneyHidden,
        ...amounts(bridgeMoney),
        companyCostParts: [{ monthCostCents: amount, countedCents: amount }],
      };
    case 'pulse.explain-profit':
      return {
        metric: 'profit',
        title: 'Profit',
        formula: 'Revenue less costs',
        moneyHidden,
        lines: [{ label: 'Profit', unit: 'money', value: amount }],
        links: [],
      };
    case 'pulse.import-history':
      return { batches: [], streams: [{ stream: 'production' }] };
    case 'pulse.import-presets':
    case 'pulse.jobs-by-customer':
    case 'pulse.previous-crew':
      return [];
    case 'pulse.rate-for-entry':
      return { found: true, source: 'site', rateCents: amount, overtimeRateCents: amount };
    case 'pulse.log-grid':
      return { siteId: 's', date: from, rows: [], paid: [], indirect: [], totals: {}, canEdit: false };
    case 'pulse.programs':
      return { programs: [], notTracked: [], available: true, moneyHidden, totals: amounts(profitMoney) };
    case 'pulse.program-count':
      return { count: 0 };
    case 'pulse.program-availability':
      return { available: true, readOnly: false };
    case 'pulse.job-program':
      return { jobId: id, moneyHidden, blocks: [], available: false };
    case 'pulse.job-shipments':
      return { linked: true, moneyHidden, rows: [{ orderId: 'o', labelCents: amount }] };
    case 'pulse.job-tasks':
      return { hasProject: false, tasks: [] };
    case 'pulse.job-task-costs':
      return {
        hasProject: true,
        moneyHidden,
        untaggedEntries: 0,
        rows: [{ laborCostCents: amount, sharePct: amount }],
      };
    case 'pulse.suggest-pace':
      return { days: 0, jobs: 0, median: null, low: null, high: null };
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
