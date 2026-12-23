import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { ACCEPTED_DIFFS } from '../../permissions/test/accepted-diffs';
import {
  absentAtBaseline,
  decisions,
  approvedHttp,
  approvedBaselineData,
  missingRouteAnswer,
  planReadSinceBaseline,
  planReadsSinceBaseline,
  routeAbsentAtBaseline,
  supervisorHistory,
} from '../scripts/approved-http';

const baseline = 'b1093c0fbf4731b1dcad539c50e1f2ad026d983b';

it('matches only the three paired HTTP inputs in the owner decision registry', () => {
  const approved = ACCEPTED_DIFFS.filter((d) => d.decision.startsWith('T08-'));
  expect(approved.map((d) => d.decision)).toEqual(['T08-01', 'T08-02', 'T08-03', 'T08-04']);
  expect(approved.find((d) => d.decision === 'T08-04')).toEqual({
    decision: 'T08-04',
    input: 'projects.permitted-records',
    before: 'workspace results',
    after: 'permitted records',
  });
  const pairs = decisions.map((d) => ({
    decision: d.id,
    input: d.route + '.' + d.role,
    before: d.id === 'T08-02' ? 'all summaries' : 200,
    after: d.id === 'T08-02' ? 'authorized summaries' : d.candidate,
  }));
  expect(pairs).toEqual(approved.filter((d) => d.decision !== 'T08-04'));
  expect(pairs.map((d) => d.decision)).not.toContain('T08-04');
  expect(decisions.map((d) => d.app)).not.toContain('projects');
  const workflow = readFileSync(new URL('../../../.github/workflows/nightly.yml', import.meta.url), 'utf8');
  expect(workflow.match(/^\s*T08_BASE_REVISION:\s*([0-9a-f]{40})$/m)?.[1]).toBe(baseline);
});

for (const decision of decisions) {
  it('pins ' + decision.id + ' to the selected CI baseline, sessions, GET and full/view-only plans', () => {
    const d = decision;
    const c = {
      id: d.route + '.' + d.role,
      route: d.route,
      role: d.role,
      plan: 'C-63',
      expected: d.candidate,
      expectedCode: d.candidate === 403 ? 'FORBIDDEN' : undefined,
    };
    const { email } = d;
    expect(approvedHttp(baseline, c, d, email, email)).toBe(d.id);
    expect(approvedHttp(baseline, { ...c, id: 'v.' + c.id, plan: 'V-' + d.app }, d, email, email)).toBe(d.id);
    expect(approvedHttp('abcdef0', c, d, email, email)).toBeUndefined();
    for (const change of [
      { plan: 'L-' + d.app, id: 'l.' + c.id },
      { plan: 'V-' + d.app },
      { plan: 'C-62' },
      { role: 'other' },
      { route: 'other' },
      { id: 'other' },
      { expected: 404 },
      { expectedCode: 'OTHER' },
    ]) {
      expect(approvedHttp(baseline, { ...c, ...change }, d, email, email)).toBeUndefined();
    }
    for (const change of [
      { method: 'POST' },
      { app: 'projects' },
      { path: '/api/other' },
      { permission: 'other' },
    ]) {
      expect(approvedHttp(baseline, c, { ...d, ...change }, email, email)).toBeUndefined();
    }
    expect(approvedHttp(baseline, c, d, 'wrong', email)).toBeUndefined();
    expect(approvedHttp(baseline, c, d, email, 'wrong')).toBeUndefined();
  });
}

it('requires meaningful T-10 payloads and rejects malformed and duplicated stream summaries', () => {
  expect(approvedBaselineData('T08-01', [])).toBe(false);
  expect(approvedBaselineData('T08-01', [{ id: 'test' }])).toBe(false);
  expect(approvedBaselineData('T08-03', [{ id: 'test' }])).toBe(false);
  const streams = ['production', 'indirect_time', 'time_punches', 'materials'].map((stream) => ({
    stream,
    rows: 0,
  }));
  for (const side of ['baseline', 'candidate'] as const) {
    const summaries =
      side === 'candidate'
        ? streams
        : [
            ...streams,
            ...[
              'clients',
              'job_types',
              'jobs',
              'job_plans',
              'labor_rates',
              'paid_hours',
              'items',
              'costs',
              'revenue',
              'services',
              'services_done',
              'target_pace',
              'goals',
            ].map((stream) => ({ stream, rows: 0 })),
          ];
    const data = { streams: summaries, batches: [{ id: 'sample', stream: 'production' }] };
    expect(supervisorHistory(data, side)).toBe(true);
    expect(supervisorHistory({ ...data, batches: [{ id: 'other', stream: 'labor_rates' }] }, side)).toBe(
      false,
    );
    for (const change of [
      summaries.slice(1),
      [...summaries, ...streams],
      [...summaries.slice(1), { stream: 'production', rows: -1 }],
      [...summaries.slice(1), { stream: 'unknown', rows: 0 }],
    ]) {
      expect(supervisorHistory({ ...data, streams: change }, side)).toBe(false);
    }
  }
});

it.each(planReadsSinceBaseline)(
  'lets $route differ only on the pinned revision and a view only plan',
  (r) => {
    const probe = { route: r.route, plan: 'V-' + r.app };
    expect(r.added).toMatch(/^#\d+$/);
    expect(planReadSinceBaseline(baseline, probe, r)).toBe(true);
    expect(planReadSinceBaseline('abcdef0', probe, r)).toBe(false);
    for (const plan of ['C-63', 'L-' + r.app, 'V-crm'])
      expect(planReadSinceBaseline(baseline, { ...probe, plan }, r)).toBe(false);
    expect(planReadSinceBaseline(baseline, { ...probe, route: 'other' }, r)).toBe(false);
    for (const change of [
      { app: 'crm' },
      { path: '/api/other' },
      { permission: 'other' },
      { method: 'POST' },
    ])
      expect(planReadSinceBaseline(baseline, probe, { ...r, ...change })).toBe(false);
  },
);

describe('routes absent on the pinned baseline', () => {
  it('lists each route once, with the pull request that added it', () => {
    expect(absentAtBaseline.map((r) => r.route)).toEqual([
      'crm.account-panel',
      'projects.production',
      'crew.everything',
      'crew.person-panel',
      'crew.agency-panel',
      'projects.program-work-orders',
      'projects.program-work-order',
      'projects.program-lines',
      'projects.program-plan',
      'projects.export-zip',
      'pulse.client-panel',
      'projects.customer-panel',
      'ledger.customer-panel',
      'ledger.vendor-panel',
      'projects.project-panel',
    ]);
    for (const r of absentAtBaseline) expect(r.added).toMatch(/^#\d+$/);
  });

  it.each(absentAtBaseline)('matches $route only on the pinned revision, exact route and fixture', (r) => {
    const probe = { route: r.route };
    const route = { app: r.app, path: r.path, permission: r.permission };
    expect(routeAbsentAtBaseline(baseline, probe, route, r.fixture)).toBe(true);
    expect(routeAbsentAtBaseline('abcdef0', probe, route, r.fixture)).toBe(false);
    expect(routeAbsentAtBaseline(baseline, probe, { ...route, method: 'POST' }, r.fixture)).toBe(false);
    expect(routeAbsentAtBaseline(baseline, { route: 'crew.people' }, route, r.fixture)).toBe(false);
    for (const change of [
      { app: r.app === 'ledger' ? 'crew' : 'ledger' },
      { path: r.path + '/other' },
      { permission: 'membership' },
    ])
      expect(routeAbsentAtBaseline(baseline, probe, { ...route, ...change }, r.fixture)).toBe(false);
    if (r.fixture) expect(routeAbsentAtBaseline(baseline, probe, route, 'OTHER')).toBe(false);
  });

  it('reads the missing route answer of the CRM catch-all handler, and the Next page elsewhere', async () => {
    const page = () =>
      new Response('Not Found', { status: 404, headers: { 'content-type': 'text/html; charset=utf-8' } });
    const json = (message: string, status = 404) =>
      Response.json({ ok: false, error: { code: 'NOT_FOUND', message } }, { status });
    const missing = 'No such API endpoint';
    expect(await missingRouteAnswer('crm', json(missing))).toBe(true);
    expect(await missingRouteAnswer('crm', json('Item not found'))).toBe(false);
    expect(await missingRouteAnswer('crm', json(missing, 200))).toBe(false);
    expect(await missingRouteAnswer('crm', page())).toBe(false);
    expect(await missingRouteAnswer('projects', page())).toBe(true);
    expect(await missingRouteAnswer('projects', json(missing))).toBe(false);
  });

  it('does not cover the Ledger archive, which the baseline has', () => {
    expect(
      routeAbsentAtBaseline(
        baseline,
        { route: 'ledger.export-zip' },
        { app: 'ledger', path: '/api/v1/export/everything.zip', permission: 'export:run' },
      ),
    ).toBe(false);
  });
});
