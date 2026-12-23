import { describe, it, expect } from 'vitest';
import {
  pulseRecordChecks,
  pulseRecordReads,
  validPulseRecordRead,
  mockPulseRecord,
} from '../scripts/pulse-record-reads';

const roles = ['owner', 'admin', 'manager', 'supervisor', 'viewer', 'none'];
const ids: Record<string, string> = { jobId: 'j', missingJobId: 'gone', missingRecordId: 'missing' };
describe('Pulse record exchanges', () => {
  it('covers every manifest entry and fixture variant for all six roles', () => {
    const counts = { 200: 0, 403: 0, 404: 0 };
    for (const role of roles) {
      const paths = new Set<string>();
      for (const [route, status, key] of pulseRecordChecks(role)) {
        const { path } = pulseRecordReads[route as keyof typeof pulseRecordReads];
        const id = key ? ids[key] : undefined;
        expect(path.includes(':id')).toBe(Boolean(id));
        paths.add(path.replace(':id', id ?? ''));
        counts[status]++;
        if (status === 200) {
          const data = mockPulseRecord(route, role, id);
          expect(validPulseRecordRead(route, data, role, id), route).toBe(true);
          for (const bad of [undefined, null, {}, [{}]])
            expect(validPulseRecordRead(route, bad, role, id)).toBe(false);
        }
      }
      expect(paths.size).toBe(82);
      expect(new Set(pulseRecordChecks(role).map(([name]) => name)).size).toBe(73);
    }
    expect(counts).toEqual({ 200: 320, 403: 110, 404: 62 });
  });
  it('restricts both supervisor import summaries and batch details to floor streams', () => {
    const valid = (stream: string, batch: string) =>
      validPulseRecordRead(
        'pulse.import-history',
        { streams: [{ stream }], batches: [{ id: 'b', stream: batch }] },
        'supervisor',
      );
    expect(valid('production', 'materials')).toBe(true);
    expect(valid('labor_rates', 'production')).toBe(false);
    expect(valid('production', 'labor_rates')).toBe(false);
  });
  it('enforces grants before missing record status', () => {
    for (const role of roles) {
      const response = (key: string) =>
        pulseRecordChecks(role).find(
          ([route, , fixture]) => route === 'pulse.quote-from-job' && fixture === key,
        )?.[1];
      const denied = ['supervisor', 'none'].includes(role);
      expect(response('jobId')).toBe(denied ? 403 : 200);
      expect(response('missingJobId')).toBe(denied ? 403 : 404);
    }
    expect(() => pulseRecordChecks('bad')).toThrow();
  });
  it.each(['pulse.job-plans', 'pulse.job-prices', 'pulse.quote-from-job'])(
    'rejects wrong job in %s',
    (route) => {
      const ok = mockPulseRecord(route, 'owner', 'j');
      expect(validPulseRecordRead(route, ok, 'owner', 'other')).toBe(false);
    },
  );
  it.each(['pulse.profit', 'pulse.job-days'])('checks masked totals and all detail rows for %s', (route) => {
    const data = mockPulseRecord(route, 'supervisor', 'j') as {
      total: Record<string, unknown>;
      rows: Record<string, unknown>[];
    };
    for (const field of ['marginBp', 'revenueCents', 'costCents', 'profitCents']) {
      for (const value of [0, undefined]) {
        const changed = { ...data.total, [field]: value };
        expect(validPulseRecordRead(route, { ...data, total: changed }, 'supervisor')).toBe(false);
        expect(validPulseRecordRead(route, { ...data, rows: [...data.rows, changed] }, 'supervisor')).toBe(
          false,
        );
      }
    }
  });
  it('checks price masking separately from job identity', () => {
    const data = mockPulseRecord('pulse.job-prices', 'supervisor', 'j') as Record<string, unknown>[];
    for (const field of ['unitPrice', 'billRateCents', 'materialCostPerUnit']) {
      expect(validPulseRecordRead('pulse.job-prices', [{ ...data[0], [field]: 0 }], 'supervisor', 'j')).toBe(
        false,
      );
    }
  });
});

describe('Pulse JSON report visibility', () => {
  it('checks every report as JSON with 15 money-only reports and 4 masked reports', () => {
    const reportRoutes = Object.entries(pulseRecordReads).filter(([key]) => key.startsWith('pulse.report.'));
    expect(reportRoutes).toHaveLength(19);
    for (const [name, { path, permission }] of reportRoutes) {
      expect(permission).toBe('pulse:read');
      expect(path).toMatch(/^\/api\/v1\/reports\/[a-z-]+$/);
      expect(name).toBe('pulse.report.' + path.split('/').pop());
    }
    for (const role of roles) {
      const visible = pulseRecordChecks(role)
        .filter(([key, status]) => key.startsWith('pulse.report.') && status === 200)
        .map(([key]) => key);
      if (role === 'supervisor') {
        expect(visible.sort()).toEqual([
          'pulse.report.audit-log',
          'pulse.report.daily-production-log',
          'pulse.report.pace-vs-target',
          'pulse.report.paid-time-not-on-any-job',
        ]);
      } else expect(visible).toHaveLength(role === 'none' ? 0 : 19);
    }
  });
  it('rejects financial values in hidden rows, totals, summaries, charts, annotations and links', () => {
    const name = 'pulse.report.paid-time-not-on-any-job';
    const clean = mockPulseRecord(name, 'supervisor') as Record<string, unknown>;
    const leaked = { missing_cost: 0 };
    for (const patch of [
      { rows: [{ id: 'r', cells: leaked }] },
      { total: leaked },
      { total: {} },
      { summary: [{ label: 'Cost', kind: 'money', value: 10 }] },
      { chart: { format: 'money' } },
      { aside: { valueCents: 1 } },
      { invoiceLink: '/billing' },
      { moneyHidden: false },
      { slug: 'job-profit' },
      { columns: [{ key: 'missing_cost', label: 'Cost', kind: 'text' }] },
      { rows: [{ id: 'r', cells: { missing_cost: null, other_cost: 1 } }] },
    ])
      expect(validPulseRecordRead(name, { ...clean, ...patch }, 'supervisor')).toBe(false);
  });
  it('allows an empty reporting month but still validates totals', () => {
    const name = 'pulse.report.paid-time-not-on-any-job';
    const empty = { ...(mockPulseRecord(name, 'supervisor') as object), rows: [] };
    expect(validPulseRecordRead(name, empty, 'supervisor')).toBe(true);
    expect(validPulseRecordRead(name, { ...empty, total: { missing_cost: 10 } }, 'supervisor')).toBe(false);
  });
  it('checks both units and every series in combined charts', () => {
    const name = 'pulse.report.paid-time-not-on-any-job';
    const validate = (chart: unknown, role = 'supervisor') =>
      validPulseRecordRead(name, { ...(mockPulseRecord(name, role) as object), chart }, role);
    const series = [{ id: 'hours', label: 'Hours', values: [1, null] }];
    const lines = [{ id: 'cost', label: 'Cost', values: [2400, 0] }];
    const chart = { type: 'combo', format: 'hours', lineFormat: 'money', series, lines };
    expect(validate(chart)).toBe(false);
    expect(validate(chart, 'owner')).toBe(true);
    expect(validate({ ...chart, format: 'money', lineFormat: 'hours' })).toBe(false);
    expect(validate({ ...chart, lineFormat: 'percent' })).toBe(true);
    expect(validate({ ...chart, lineFormat: undefined })).toBe(false);
    for (const axis of ['series', 'lines'])
      expect(
        validate({ ...chart, lineFormat: 'hours', [axis]: [{ ...series[0], values: [{ amount: 1 }] }] }),
      ).toBe(false);
  });

  it('limits row, total and summary cells to scalar report values', () => {
    const name = 'pulse.report.job-profit';
    const clean = mockPulseRecord(name, 'owner') as object;
    for (const value of [null, 'label', 1.5, 0, NaN, Infinity, -Infinity, true, undefined, {}, ['nested']]) {
      const allowed = value === null || typeof value === 'string' || Number.isFinite(value);
      const cells = { missing_cost: value };
      for (const patch of [
        { rows: [{ id: 'row', cells }] },
        { total: cells },
        { summary: [{ kind: 'money', label: 'Rate', value }] },
      ])
        expect(validPulseRecordRead(name, { ...clean, ...patch }, 'owner')).toBe(allowed);
    }
  });
  it('keeps before and after values blank in audit rows even if their columns use text', () => {
    const name = 'pulse.report.audit-log';
    const clean = mockPulseRecord(name, 'supervisor') as Record<string, unknown>;
    for (const field of ['before', 'after']) {
      const cells = { before: null, after: null, [field]: '123' };
      expect(validPulseRecordRead(name, { ...clean, rows: [{ id: 'e', cells }] }, 'supervisor')).toBe(false);
    }
  });
  it('tests grants before job existence and rejects leaked shipping and labor costs', () => {
    for (const [name, key] of [
      ['pulse.job-shipments', 'labelCents'],
      ['pulse.job-task-costs', 'laborCostCents'],
      ['pulse.job-task-costs', 'sharePct'],
    ] as const) {
      const guest = pulseRecordChecks('none').filter(([route]) => route === name);
      expect(guest.map(([, status]) => status)).toEqual([403, 403]);
      const checks = pulseRecordChecks('supervisor').filter(([route]) => route === name);
      expect(checks.map(([, status]) => status)).toEqual([200, 404]);
      const data = mockPulseRecord(name, 'supervisor', 'j') as { rows: Record<string, unknown>[] };
      data.rows[0]![key] = 0;
      expect(validPulseRecordRead(name, data, 'supervisor', 'j')).toBe(false);
    }
  });
  it('checks nested cost components, entry rates, and explanations', () => {
    for (const [name, patch] of [
      ['pulse.bridge', { grossPayCents: 1 }],
      ['pulse.bridge', { companyCostParts: [{ monthCostCents: 0, countedCents: null }] }],
      ['pulse.rate-for-entry', { overtimeRateCents: 0 }],
      ['pulse.explain-profit', { lines: [{ label: 'Cost', unit: 'money', value: 1 }] }],
    ] as const) {
      const clean = mockPulseRecord(name, 'supervisor', 'j') as Record<string, unknown>;
      expect(validPulseRecordRead(name, { ...clean, ...patch }, 'supervisor', 'j')).toBe(false);
    }
  });
});
