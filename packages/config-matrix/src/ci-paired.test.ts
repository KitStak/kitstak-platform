import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { httpDiagnostic } from '../scripts/http-diagnostic';
import { compareCi } from '../scripts/ci-paired';
import type { MatrixApp } from './configurations';
import { extraProjectReads } from '../scripts/project-extra-reads';
import { projectExtraMock } from './project-extra-mock';
import { crmReads } from '../scripts/crm-reads';
import { crmMock } from './crm-mock';
import { extraPulseReads } from '../scripts/pulse-extra-reads';
import { pulseExtraMock } from './pulse-extra-mock';
import { extraWmsReads } from '../scripts/wms-extra-reads';
import { wmsExtraMock } from './wms-extra-mock';
import { recordMock } from './record-mock';
import { crmRecordReads } from '../scripts/crm-record-reads';
import { mockProjectsRecord, projectsRecordReads } from '../scripts/projects-record-reads';
import { crewMock } from './crew-mock';
import { absentAtBaseline } from '../scripts/approved-http';
import { wmsMock } from './wms-mock';
import { pulseMock } from './pulse-mock';
import { ledgerMock } from './ledger-mock';

vi.mock('node:timers/promises', async (original) => ({
  ...(await original<typeof import('node:timers/promises')>()),
  setTimeout: vi.fn(async () => {}),
}));

let dir: string;
const uuid = (i: number) => '01234567-1234-4567-8901-' + String(i).padStart(12, '0');
const records: Record<MatrixApp, Record<string, string>> = {
  crm: { boardId: uuid(1), itemId: uuid(20), workspaceId: uuid(21), missingRecordId: uuid(22) },
  projects: {
    programKey: 'DUDE',
    projectId: uuid(2),
    projectKey: 'WEB',
    taskId: uuid(23),
    missingRecordId: uuid(22),
  },
  pulse: { jobId: uuid(3), missingJobId: uuid(10), missingRecordId: uuid(22) },
  ledger: {
    invoiceId: uuid(4),
    missingExpenseId: uuid(11),
    missingInvoiceId: uuid(12),
    missingAttachmentId: uuid(13),
    missingImportBatchId: uuid(14),
    missingCustomerId: uuid(15),
    missingEstimateId: uuid(16),
    missingVendorId: uuid(23),
  },
  portal: {},
  crew: {
    personId: uuid(5),
    visiblePersonId: uuid(6),
    hiddenPersonId: uuid(7),
    missingFileId: uuid(17),
    missingPayrollId: uuid(18),
    missingBatchId: uuid(19),
    missingAgencyId: uuid(23),
  },
  wms: { warehouseId: uuid(8), hiddenWarehouseId: uuid(9), missingRecordId: uuid(22) },
};
beforeEach(() => {
  vi.mocked(pause).mockClear();
  dir = mkdtempSync(join(tmpdir(), 'ci-paired-'));
  vi.stubEnv('T08_BASE_FIXTURE', join(dir, 'base'));
  vi.stubEnv('T08_NEXT_FIXTURE', join(dir, 'next'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const run = (app: MatrixApp, next = records[app], state?: string) => {
  writeFileSync(join(dir, 'base'), JSON.stringify(records[app] ?? {}));
  writeFileSync(join(dir, 'next'), JSON.stringify(next ?? {}));
  return compareCi(app, 'b1093c0fbf4731b1dcad539c50e1f2ad026d983b', '456abcd', state);
};
it('rejects missing, mismatched or unsafe fixture IDs before logging in', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  for (const jobId of ['', uuid(4), '../unsafe']) {
    await expect(run('pulse', { ...records.pulse, jobId })).rejects.toThrow('Missing or mismatched record');
  }
  await expect(run('projects', { ...records.projects, projectKey: 'ALT' })).rejects.toThrow(
    'Missing or mismatched record',
  );
  for (const projectKey of ['../unsafe', uuid(2), 'web']) {
    for (const side of ['base', 'next'])
      writeFileSync(join(dir, side), JSON.stringify({ ...records.projects, projectKey }));
    await expect(compareCi('projects', '123abcd', '456abcd')).rejects.toThrow('Missing or mismatched record');
  }
  await expect(run('crm', {})).rejects.toThrow('Invalid fixture');
  const dup = { ...records.wms, warehouseId: uuid(8), hiddenWarehouseId: uuid(8) };
  for (const side of ['base', 'next']) writeFileSync(join(dir, side), JSON.stringify(dup));
  await expect(compareCi('wms', '123abcd', '456abcd')).rejects.toThrow('distinct records');
  expect(fetch).not.toHaveBeenCalled();
});

it('validates the job before attempting a demo login', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  await expect(compareCi('https://example.test', '123abcd', '456abcd')).rejects.toThrow();
  await expect(compareCi('constructor', '123abcd', '456abcd')).rejects.toThrow();
  await expect(compareCi('crew', '123abcd', '123abcd')).rejects.toThrow();
  for (const state of ['V', 'L'])
    await expect(run('portal', undefined, state)).rejects.toThrow('Invalid comparison');
  for (const state of ['A', '', 'l', 'V-crm'])
    await expect(run('crm', undefined, state)).rejects.toThrow('Invalid comparison');
  vi.stubEnv('CONFIG_MATRIX_ENVIRONMENT', 'production');
  await expect(run('crew')).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
});

it('refuses an authentication redirect without following it', async () => {
  const calls: unknown[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    calls.push([url, init.redirect]);
    return new Response(null, { status: 307, headers: { location: 'https://example.test' } });
  });
  await expect(run('crew')).rejects.toThrow('Demo authentication failed');
  expect(calls).toEqual([['http://127.0.0.1:3741/api/auth/sign-in/email', 'manual']]);
});

const sensitive = 'session=private; user@example.test /private/path';
it.each([
  ['ECONNRESET', 'reset'],
  ['UND_ERR_SOCKET', 'socket'],
  [sensitive, 'unknown'],
])('reports only the transport class for a failed candidate probe (%#)', async (code, expected) => {
  mockServers('projects', { state: 'V' });
  const server = globalThis.fetch;
  let failures = 0;
  vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
    if (input.startsWith('http://127.0.0.1:3742/api/v1/')) {
      failures++;
      throw new TypeError(sensitive, { cause: { code, message: sensitive } });
    }
    return server(input, init);
  });
  expect(await run('projects', undefined, 'V').catch(httpDiagnostic)).toBe(
    'phase=probe side=candidate transport=' + expected,
  );
  expect(failures).toBe(1);
});

it.each([
  ['sign-in/email', 'sign-in', 429],
  ['organization/set-active', 'organization', 503],
  ['get-session', 'session', 401],
] as const)('reports only the phase, side and status for %s', async (endpoint, phase, status) => {
  mockServers('pulse', { state: 'L' });
  const server = globalThis.fetch;
  vi.stubGlobal('fetch', async (input: string, init: RequestInit) =>
    input.endsWith('/api/auth/' + endpoint)
      ? new Response(sensitive, { status, statusText: sensitive, headers: { 'set-cookie': sensitive } })
      : server(input, init),
  );
  expect(await run('pulse', undefined, 'L').catch(httpDiagnostic)).toBe(
    'phase=' + phase + ' side=baseline status=' + status,
  );
  expect(httpDiagnostic(new Error(sensitive))).toBe('');
});

const absentPaths = absentAtBaseline.map((r) => ({
  app: r.app,
  path: new RegExp('^' + r.path.split('?')[0]!.replaceAll(':id', '[^/]+') + '$'),
}));

function mockServers(
  app: MatrixApp,
  options: {
    state?: 'V' | 'L';
    reportFault?: 'candidate';
    leakedData?: boolean;
    productionFault?: 'allow' | 'malformed' | 'baseline';
    archiveFault?: 'baseline' | 'candidate';
    wrongUser?: boolean;
    malformed?: boolean;
    wrongProjectAccess?: boolean;
    wrongBoard?: boolean;
    payColumn?: string;
    leakedList?: 'both' | 'candidate';
    sessions?: string[];
    unexpectedError?: boolean;
    wrongRecord?: boolean;
    wrongReason?: boolean;
    allowedWrite?: boolean;
    drift?:
      'baseline-denied' | 'candidate-allowed' | 'wrong-code' | 'leak' | 'bad-streams' | 'missing-streams';
  } = {},
) {
  const mockRecord = recordMock(app, records[app]);
  const identities = new Map<string, string>();
  const roles = new Set<string>();
  vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
    const url = new URL(input);
    const { origin, pathname, port } = url;
    const headers = new Headers(init.headers);
    expect(['http://127.0.0.1:3741', 'http://127.0.0.1:3742']).toContain(origin);
    expect(init.redirect).toBe('manual');
    expect(headers.get('origin')).toBe(origin);
    const cookie = headers.get('cookie') ?? '';
    if (pathname === '/api/auth/sign-in/email') {
      expect(cookie).toBe('');
      const { email } = JSON.parse(String(init.body));
      if (!/^[a-z-]+@(?:northwind-robotics\.example|example\.test)$/.test(email))
        throw Error('Unexpected identity');
      const token = 'session=private-' + port + '-' + identities.size;
      identities.set(token, email);
      return Response.json({}, { headers: { 'set-cookie': token + '; Path=/; HttpOnly' } });
    }
    const email = identities.get(cookie);
    if (!email || !cookie.startsWith('session=private-' + port + '-')) throw Error('Crossed sessions');
    const org = 'fixture-' + port;
    if (pathname === '/api/auth/organization/set-active') {
      const slug = email.endsWith('@example.test') ? 'kitstak' : 'northwind-robotics';
      expect(JSON.parse(String(init.body))).toEqual({ organizationSlug: slug });
      identities.set(cookie + '-fresh', email);
      identities.delete(cookie);
      return Response.json({ id: org, slug }, { headers: { 'set-cookie': cookie + '-fresh; Path=/' } });
    }
    expect(headers.get('x-org-id')).toBe(org);
    if (pathname === '/api/auth/get-session') {
      options.sessions?.push(cookie);
      return Response.json({
        user: { email: options.wrongUser ? 'wrong@example.test' : email },
        session: { activeOrganizationId: org },
      });
    }
    roles.add(email.split('@')[0]!);
    const owner = email.startsWith('maya@') || email.includes('-owner@');
    const lucas = email.startsWith('lucas@');
    const write = app === 'crm' && pathname === '/api/v1/teams' && init.method === 'POST';
    const leak = options.leakedList === 'both' || (options.leakedList === 'candidate' && port === '3742');
    const malformed = options.malformed && port === '3742' && owner;
    if (app === 'projects' && pathname === '/api/v1/programs/DUDE/production') {
      if (port === '3741')
        return new Response('Not Found', {
          status: options.productionFault === 'baseline' ? 200 : 404,
          headers: { 'content-type': 'text/html' },
        });
      if (options.productionFault === 'allow' || options.productionFault === 'malformed')
        return Response.json({
          data: mockProjectsRecord(
            'projects.production',
            'owner',
            options.productionFault === 'allow' ? 'DUDE' : 'OTHER',
          ),
        });
    }
    if (app === 'portal') {
      if (pathname === '/api/search') {
        expect(init.method).toBe('POST');
        expect(JSON.parse(String(init.body))).toEqual({ q: 'matrix-fixture' });
        return Response.json({ ok: true, results: [] });
      }
      expect(pathname).toBe('/api/search/recent');
      expect(init.method).toBe('GET');
      return Response.json({ ok: true, results: [], suggested: malformed ? null : [] });
    }
    if (write) {
      expect(lucas).toBe(true);
      expect(JSON.parse(String(init.body))).toEqual({ name: 'T08 Guest Regression Team' });
      if (options.allowedWrite) return Response.json({ data: {} }, { status: 201 });
    } else expect(init.method).toBe('GET');
    const unprovisioned = app === 'wms' && email.startsWith('maya@');
    // The pinned baseline refuses this download on a view only plan. Since F-156 it is a read.
    if (
      app === 'projects' &&
      options.state === 'V' &&
      port === (options.reportFault === 'candidate' ? '3742' : '3741') &&
      /^\/api\/v1\/programs\/[^/]+\/report$/.test(pathname)
    )
      return Response.json({ error: { code: 'NOT_ENTITLED' } }, { status: 402 });
    // The pinned baseline has none of the routes added since. Its answer is the Next missing page,
    // or the JSON of the CRM's catch-all handler.
    if (
      absentPaths.some((r) => r.app === app && r.path.test(pathname)) &&
      !(app === 'projects' && pathname === '/api/v1/programs/DUDE/production') &&
      (port === '3741' ? options.archiveFault !== 'baseline' : options.archiveFault === 'candidate')
    ) {
      if (app === 'crm')
        return Response.json(
          { ok: false, error: { code: 'NOT_FOUND', message: 'No such API endpoint' } },
          { status: 404 },
        );
      return new Response('Not Found', { status: 404, headers: { 'content-type': 'text/html' } });
    }
    if (!unprovisioned && (options.state === 'L' || (options.state === 'V' && write))) {
      const crm = app === 'crm';
      const code = options.unexpectedError
        ? 'secretResponse'
        : options.state === 'V'
          ? 'plan.read_only'
          : app === 'wms'
            ? 'ENTITLEMENT_MISSING'
            : crm
              ? 'entitlement.missing'
              : 'NOT_ENTITLED';
      const denial =
        app === 'wms'
          ? { success: false, error: 'private', code }
          : { error: { code, module: crm ? 'crm' : undefined } };
      return Response.json(
        { ...denial, ...(options.leakedData ? { data: { private: true } } : {}) },
        { status: 402 },
      );
    }
    if (
      (app === 'pulse' && lucas && pathname === '/api/v1/people') ||
      (app === 'wms' && email.startsWith('warehouse-client@') && pathname === '/api/pickers/customers')
    ) {
      const visible =
        app === 'pulse'
          ? [{ id: 'private', email: 'private@example.test', orgRole: 'owner' }]
          : [{ id: 'private', label: 'private', sublabel: null }];
      if (port === '3741' ? options.drift !== 'baseline-denied' : options.drift === 'candidate-allowed')
        return Response.json({ data: visible });
      return Response.json(
        {
          error: { code: options.drift === 'wrong-code' ? 'NOT_FOUND' : 'FORBIDDEN' },
          ...(options.drift === 'leak' ? { data: visible } : {}),
        },
        { status: 403 },
      );
    }
    if (app === 'pulse' && email.startsWith('hannah@') && pathname === '/api/v1/import') {
      const streams = ['production', 'indirect_time', 'time_punches', 'materials'];
      if (port === '3741' || options.drift === 'bad-streams')
        streams.push(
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
        );
      if (port === '3741' && options.drift === 'missing-streams') streams.pop();
      return Response.json({
        data: { batches: [], streams: streams.map((stream) => ({ stream, rows: 0 })) },
      });
    }
    const record = mockRecord(email, url);
    if (record) return record;
    if (app === 'crm' && Object.values(crmReads).some((r) => r.path === url.pathname + url.search))
      return crmMock({ url, email, org, init, records: records[app] });
    if (app === 'pulse' && Object.values(extraPulseReads).some((r) => r.path === url.pathname + url.search))
      return pulseExtraMock({ url, email, org, init, records: records[app] });
    if (app === 'wms' && Object.values(extraWmsReads).some((r) => r.path === url.pathname + url.search))
      return wmsExtraMock({ url, email, org, init, records: records[app] });
    if (app !== 'projects' && app !== 'crm') {
      const response = { crew: crewMock, wms: wmsMock, ledger: ledgerMock, pulse: pulseMock }[app]({
        url,
        email,
        org,
        init,
        records: records[app],
      });
      if (leak && app === 'wms' && pathname === '/api/warehouses' && response.status === 200)
        return Response.json({
          success: true,
          data: [{ id: records.wms.warehouseId }, { id: records.wms.hiddenWarehouseId }],
        });
      if (
        app === 'crew' &&
        options.payColumn &&
        port === '3742' &&
        pathname === '/api/v1/export/people.csv' &&
        (email.startsWith('daniel@') || email.startsWith('crew-supervisor@'))
      )
        return new Response(
          'employee_number,first_name,' + options.payColumn + '\r\nprivate,private,private\r\n',
          { headers: { 'content-type': 'text/csv; charset=utf-8' } },
        );
      if (malformed && response.status === 200) return Response.json({ data: null });
      if (options.unexpectedError && response.status >= 400)
        return Response.json({ error: { code: 'secretResponse' } }, { status: response.status });
      return response;
    }
    if (app === 'projects') {
      const response = projectExtraMock(url, email, records.projects.projectId!);
      if (response) return response;
    }
    const id = pathname.split('/').at(-1);
    const detail = { id: options.wrongRecord ? 'wrong' : id };
    const path = pathname.slice('/api/v1/'.length);
    const board = 'boards/' + records.crm.boardId;
    const hidden =
      lucas && (app === 'crm' ? path.startsWith(board) : path === 'projects/' + records.projects.projectId);
    const denied =
      app === 'crm' &&
      (write ||
        (path === 'audit-log' && !owner && !email.startsWith('daniel@')) ||
        (lucas && ['invitations', 'members', 'teams', 'workspaces'].includes(path)));
    if (denied || hidden)
      return Response.json(
        {
          ...(hidden && options.wrongProjectAccess ? { data: { id } } : {}),
          error: {
            code: options.unexpectedError ? 'secretResponse' : hidden ? 'NOT_FOUND' : 'FORBIDDEN',
            details: write && !options.wrongReason ? { permission: 'team:write' } : { reason: 'origin' },
          },
        },
        { status: hidden ? 404 : 403 },
      );
    if (app === 'crm') {
      if (path === board) return Response.json({ data: detail });
      expect([
        'boards',
        'audit-log',
        'members',
        'teams',
        'invitations',
        'workspaces',
        'favorites',
        board + '/columns',
        board + '/groups',
        board + '/items',
      ]).toContain(path);
      if (path.startsWith(board + '/'))
        return Response.json({
          data: [{ id: 'private', boardId: options.wrongBoard ? uuid(5) : records.crm.boardId }],
        });
      if (path === 'boards' && !malformed)
        return Response.json({
          data: lucas && !leak ? [{ id: 'private' }] : [{ id: 'private' }, { id: records.crm.boardId }],
        });
      return Response.json({ data: malformed && path === 'boards' ? [{}] : [{ id: 'private' }] });
    }
    const timer = owner
      ? {
          id: 'private',
          taskId: 'private',
          projectId: 'private',
          startedAt: '2026-10-01T00:00:00Z',
          endedAt: null,
        }
      : null;
    switch (path) {
      case 'time/running':
        return Response.json(malformed ? {} : { data: timer });
      case 'projects':
        return Response.json({
          data: malformed ? [{}] : (options.wrongProjectAccess ? lucas : owner) ? [{ id: uuid(2) }] : [],
        });
      case 'me':
        return Response.json({
          data: {
            user: { email: malformed ? 'wrong' : email },
            org: { id: org },
            orgRole:
              owner || (lucas && options.wrongProjectAccess)
                ? 'owner'
                : lucas
                  ? 'guest'
                  : email.startsWith('daniel@')
                    ? 'admin'
                    : email.startsWith('aisha@')
                      ? 'viewer'
                      : 'member',
            unread: 1,
            runningTimer: timer,
          },
        });
      case 'notifications':
        return Response.json({ data: { items: malformed ? [{}] : [], unread: 0 } });
      case 'notifications/unread':
        return Response.json({ data: { count: malformed ? -1 : 0 } });
      case 'search':
        expect(new URL(input).search).toBe('?q=demo');
        return Response.json({
          data: { people: [], tasks: [], projects: [], programs: [], goals: malformed ? null : [] },
        });
      case 'recents':
        return Response.json({ data: [malformed ? detail : { entityId: 'private' }] });
    }
    if (
      [
        'people',
        'forms',
        'automations',
        'automations/runs',
        'goals',
        'spaces',
        'labels',
        'dashboards',
        'my-tasks',
      ].includes(path)
    )
      return Response.json({ data: malformed ? [{}] : [detail] });
    expect(path).toBe('projects/' + records.projects.projectId);
    return Response.json({ data: detail });
  });
  return roles;
}

it.each([
  ['wms', 1206, 6],
  ['portal', 16, 8],
  ['crm', 601, 8],
  ['projects', 784, 8],
  ['pulse', 690, 6],
  ['crew', 200, 11],
  ['ledger', 144, 8],
] as const)('uses isolated demo sessions for %s', async (app, pairs, count) => {
  const roles = mockServers(app);
  const report = await run(app);
  expect(report.results.filter((r) => !r.pass).map((r) => r.id)).toEqual([]);
  expect(report.failed).toBe(0);
  expect(report.pairs).toBe(pairs);
  expect(new Set(report.results.map((r) => r.id)).size).toBe(pairs);
  expect(roles.size).toBe(count);
  expect(vi.mocked(pause).mock.calls).toEqual(app === 'crew' ? [[62_000]] : []);
  if (app === 'crew') {
    expect(roles.has('liam')).toBe(true);
    expect(
      report.results.find((r) => r.role === 'synthetic-admin' && r.route === '/api/v1/me'),
    ).toMatchObject({ expectedCrewRole: 'admin' });
  }
  if (app === 'wms') {
    const excluded = report.results.filter((r) => r.role === 'unprovisioned');
    expect(excluded).toHaveLength(201);
    expect(excluded.every((r) => r.expected === 403)).toBe(true);
  }
  if (app === 'ledger') {
    // The seeded invoice belongs to Kitstak. Northwind cannot discover it.
    for (const [role, status] of [
      ['owner', 404],
      ['submitter', 403],
      ['kitstak-owner', 200],
    ] as const)
      expect(report.results.find((r) => r.id === 'ledger.invoice.' + role + '.invoiceid')?.expected).toBe(
        status,
      );
  }
  if (['portal', 'projects', 'crm'].includes(app))
    expect([...roles]).toEqual(['maya', 'daniel', 'sofia', 'liam', 'hannah', 'ethan', 'aisha', 'lucas']);
  if (app === 'portal' || app === 'crm') {
    for (const role of ['owner', 'admin', 'member1', 'member2', 'member3', 'member4', 'viewer', 'guest']) {
      const expected =
        app === 'portal'
          ? ['POST /api/search', 'GET /api/search/recent']
          : ['boards', 'favorites', 'audit-log', 'invitations', 'members', 'teams', 'workspaces'].map(
              (p) => 'GET /api/v1/' + p,
            );
      if (app === 'crm')
        for (const suffix of ['', '/columns', '/groups', '/items'])
          expected.push('GET /api/v1/boards/:id' + suffix);
      if (app === 'crm')
        expected.push(...Object.values({ ...crmReads, ...crmRecordReads }).map((r) => 'GET ' + r.path));
      if (app === 'crm' && role === 'guest') expected.push('POST /api/v1/teams');
      expect(
        report.results
          .filter((r) => r.role === role)
          .map((r) => r.method + ' ' + r.route)
          .sort(),
      ).toEqual(expected.sort());
    }
  }
  if (app === 'wms' || app === 'pulse') {
    const issue = app === 'wms' ? 'wms.list-picker-customers.client' : 'pulse.people.none';
    expect(report.results.find((r) => r.id === issue)).toMatchObject({
      expected: 403,
      expectedCode: 'FORBIDDEN',
      decision: app === 'wms' ? 'T08-03' : 'T08-01',
      baselineExpected: 200,
      baseline: { status: 200, code: null, pass: true },
      candidate: { status: 403, code: 'FORBIDDEN', pass: true },
    });
  }
  if (app === 'projects') {
    const inventory: Record<string, string[]> = JSON.parse(
      readFileSync(new URL('../../permissions/test/route-methods.json', import.meta.url), 'utf8'),
    );
    const direct = new Set(
      inventory
        .projects!.filter((line) => line.startsWith('GET ') && line.includes(' direct '))
        .map((line) => line.split(' ')[1]!.replace(/\[[^/]+\]/g, ':id')),
    );
    expect(direct.size).toBeGreaterThan(0);
    const sweeps = new Set([
      '/api/v1/programs',
      '/api/v1/programs/today',
      '/api/v1/programs/:id',
      '/api/v1/notifications',
    ]);
    expect(report.results.filter((r) => sweeps.has(r.route.split('?')[0]!))).toEqual(
      report.results.slice(-32),
    );
    for (const role of ['owner', 'admin', 'member1', 'member2', 'member3', 'member4', 'viewer', 'guest']) {
      const actual = new Set(
        report.results.filter((r) => r.role === role).map((r) => r.route.split('?')[0]!),
      );
      expect(
        [...direct].filter((path) => !actual.has(path)),
        role,
      ).toEqual([]);
      const production = report.results.filter(
        (r) => r.role === role && r.route === '/api/v1/programs/:id/production',
      );
      expect(production).toMatchObject([
        {
          baseline: { status: 404, pass: true },
          candidate: { status: role === 'guest' ? 404 : 200, pass: true },
        },
      ]);
      const detail = report.results.filter((r) => r.role === role && r.route === '/api/v1/projects/:id');
      expect(detail.map((r) => r.expected)).toEqual([role === 'guest' ? 404 : 200]);
      const paths = report.results
        .filter((r) => r.role === role && r.route !== '/api/v1/projects/:id')
        .map((r) => r.route);
      expect(new Set(paths)).toEqual(
        new Set(
          [
            'people',
            'notifications',
            'notifications/unread',
            'time/running',
            'recents',
            'forms',
            'automations',
            'automations/runs',
            'goals',
            'spaces',
            'labels',
            'dashboards',
            'search?q=demo',
            'projects',
            'my-tasks',
            'me',
          ]
            .map((path) => '/api/v1/' + path)
            .concat(Object.values({ ...extraProjectReads, ...projectsRecordReads }).map((r) => r.path)),
        ),
      );
    }
  }
  expect(report.results.every((r) => r.app === app && r.plan === 'C-63')).toBe(true);
  expect(JSON.stringify(report)).not.toMatch(/@|private|fixture-|01234567|127\.0\.0\.1/);
});

it('refuses mismatched identities', async () => {
  mockServers('pulse', { wrongUser: true });
  await expect(run('pulse')).rejects.toThrow('Session does not match');
});

it('keeps known denial codes when the server answers for the wrong plan', async () => {
  mockServers('crm');
  const locked = await run('crm', undefined, 'L');
  const guestDenials = locked.results.filter(
    (r) => r.role === 'guest' && (r.route === '/api/v1/boards/:id' || r.method === 'POST'),
  );
  expect(guestDenials.map((r) => [r.pass, r.baseline.code, r.candidate.code])).toEqual([
    [false, 'NOT_FOUND', 'NOT_FOUND'],
    [false, 'FORBIDDEN', 'FORBIDDEN'],
  ]);

  mockServers('ledger', { state: 'L' });
  const full = await run('ledger');
  expect(full.failed).toBe(full.pairs);
  // The baseline has no handler for the panels, so its answer there is the missing page, with no code.
  for (const r of full.results)
    expect([r.baseline.code, r.candidate.code], r.id).toEqual([
      'baselineRouteAbsent' in r ? null : 'NOT_ENTITLED',
      'NOT_ENTITLED',
    ]);
});

it('fails unexpected denial codes without copying them into the report', async () => {
  mockServers('ledger', { unexpectedError: true });
  const report = await run('ledger');
  expect(report.failed).toBeGreaterThan(0);
  expect(report.failed).toBe(report.results.filter((r) => r.expected >= 400).length);
  for (const row of report.results.filter((r) => !r.pass)) {
    expect([row.baseline.code, row.candidate.code], row.id).toEqual([
      'baselineRouteAbsent' in row ? null : 'OTHER',
      'OTHER',
    ]);
  }
  expect(JSON.stringify(report)).not.toContain('secretResponse');
});

it('fails an allowed write or an unrelated denial even when both servers agree', async () => {
  for (const options of [{ wrongReason: true }, { allowedWrite: true }]) {
    mockServers('crm', options);
    const report = await run('crm');
    expect(report.results.filter((r) => !r.pass).map((r) => r.id)).toEqual(['crm.team.guest']);
  }
});
it('fails if both servers return another record', async () => {
  mockServers('projects', { wrongRecord: true });
  expect((await run('projects')).failed).toBe(7);
});

it('refuses malformed Projects and CRM reads even with successful statuses', async () => {
  mockServers('projects', { malformed: true });
  const report = await run('projects');
  expect(report.failed).toBe(16);
  expect(
    report.results
      .filter((r) => !r.pass)
      .every((r) => r.role === 'owner' && r.baseline.pass && !r.candidate.pass),
  ).toBe(true);
  mockServers('crm', { malformed: true });
  expect((await run('crm')).failed).toBe(1);
});

it.each([
  ['crm', '/api/v1/boards', ['guest']],
  ['wms', '/api/warehouses', ['client', 'operator', 'viewer']],
] as const)(
  'rejects hidden records in successful %s lists despite correct detail denials',
  async (app, route, roles) => {
    for (const leakedList of ['candidate', 'both'] as const) {
      mockServers(app, { leakedList });
      const report = await run(app);
      const failed = report.results.filter((row) => !row.pass);
      expect(failed.map((row) => row.role).sort()).toEqual(roles);
      for (const row of failed) {
        expect(row.route).toBe(route);
        expect(row.baseline).toMatchObject({ status: 200, pass: leakedList === 'candidate' });
        expect(row.candidate).toMatchObject({ status: 200, pass: false });
      }
      expect(JSON.stringify(report)).not.toMatch(/private|01234567/);
    }
  },
);

it.each(['pay_type', 'overtime_exempt', 'wage_per_hour', 'salary_per_year'])(
  'rejects a Crew people CSV exposing %s to either supervisor',
  async (payColumn) => {
    mockServers('crew', { payColumn });
    const report = await run('crew');
    const failed = report.results.filter((row) => !row.pass);
    expect(failed.map((r) => r.role).sort()).toEqual(['northwind-supervisor', 'supervisor']);
    for (const row of failed) {
      expect(row.route).toBe('/api/v1/export/people.csv');
      expect(row.baseline).toMatchObject({ status: 200, pass: true });
      expect(row.candidate).toMatchObject({ status: 200, pass: false });
    }
    expect(JSON.stringify(report)).not.toContain(payColumn);
    expect(JSON.stringify(report)).not.toContain('private');
  },
);
it('rejects CRM collections carrying a different board ID on both revisions', async () => {
  mockServers('crm', { wrongBoard: true });
  const report = await run('crm');
  const failed = report.results.filter((r) => !r.pass);
  expect(failed).toHaveLength(21);
  for (const role of ['owner', 'admin', 'member1', 'member2', 'member3', 'member4', 'viewer']) {
    expect(
      failed
        .filter((r) => r.role === role)
        .map((r) => r.route)
        .sort(),
    ).toEqual(['/api/v1/boards/:id/columns', '/api/v1/boards/:id/groups', '/api/v1/boards/:id/items']);
  }
});
it.each(['portal', 'wms', 'ledger', 'crew', 'pulse'] as const)(
  'rejects malformed %s responses on one revision',
  async (app) => {
    mockServers(app, { malformed: true });
    const report = await run(app);
    expect(report.failed).toBeGreaterThan(0);
    expect(
      report.results
        .filter((r) => !r.pass)
        .every((r) => r.baseline.pass && !r.candidate.pass && r.expected === 200),
    ).toBe(true);
  },
);
it('checks Projects roles and visible IDs on both sides and verifies each distinct session once', async () => {
  const sessions: string[] = [];
  mockServers('projects', { wrongProjectAccess: true, sessions });
  const report = await run('projects');
  expect(sessions).toHaveLength(16);
  expect(new Set(sessions).size).toBe(16);
  expect(
    report.results
      .filter((r) => !r.pass)
      .map((r) => r.id)
      .sort(),
  ).toEqual([
    'projects.me.guest',
    'projects.project.guest.projectid',
    'projects.projects.guest',
    'projects.projects.owner',
  ]);
});

it.each(['crm', 'wms', 'projects', 'crew', 'pulse', 'ledger'] as const)(
  'replays every %s case with distinct view-only and locked plans',
  async (app) => {
    mockServers(app);
    const full = await run(app);
    const ids = new Set(full.results.map((r) => r.id));
    for (const state of ['V', 'L'] as const) {
      mockServers(app, { state });
      const report = await run(app, undefined, state);
      expect(report.pairs).toBe(full.pairs);
      const decisions = app === 'pulse' ? ['T08-01', 'T08-02'] : app === 'wms' ? ['T08-03'] : [];
      expect(full.results.flatMap((r) => (r.decision ? [r.decision] : [])).sort()).toEqual(decisions);
      expect(report.results.flatMap((r) => (r.decision ? [r.decision] : [])).sort()).toEqual(
        state === 'L' ? [] : decisions,
      );
      expect(report.failed).toBe(0);
      report.results.forEach((r, i) => {
        const original = full.results[i];
        expect(r.id).toBe(state.toLowerCase() + '.' + original.id);
        ids.add(r.id);
        expect([r.role, r.route, r.method, r.plan]).toEqual([
          original.role,
          original.route,
          original.method,
          state + '-' + app,
        ]);
        const file = app === 'projects' && r.route.startsWith('/api/v1/programs/:id/report?');
        if (state === 'V' && file) {
          expect(r).toMatchObject({ baselineExpected: 402, baselinePlanRefused: true });
          expect(r.baseline).toMatchObject({ status: 402, code: 'NOT_ENTITLED', pass: true });
        } else expect(r).not.toHaveProperty('baselinePlanRefused');
        if (r.role === 'unprovisioned' || (state === 'V' && r.method === 'GET')) {
          expect([r.expected, r.expectedCode, r.expectedCrewRole]).toEqual([
            original.expected,
            original.expectedCode,
            original.expectedCrewRole,
          ]);
        } else {
          expect(r.expected).toBe(402);
          expect(r.expectedCode).toBe(
            state === 'V'
              ? 'plan.read_only'
              : app === 'crm'
                ? 'entitlement.missing'
                : app === 'wms'
                  ? 'ENTITLEMENT_MISSING'
                  : 'NOT_ENTITLED',
          );
          if ('baselineRouteAbsent' in r) expect(r.baseline).toMatchObject({ status: 404, pass: true });
          else expect(r.baseline.code).toBe(r.expectedCode);
          expect(r.candidate.code).toBe(r.expectedCode);
        }
      });
      expect(JSON.stringify(report)).not.toMatch(/@|private|fixture-|01234567|127\.0\.0\.1/);
    }
    expect(ids.size).toBe(full.pairs * 3);
  },
);
it('refuses wrong plan denials, leaked response data and accepted writes on either restricted plan', async () => {
  for (const state of ['V', 'L'] as const) {
    for (const options of [{ unexpectedError: true }, { leakedData: true }, { allowedWrite: true }]) {
      mockServers('crm', { state, ...options });
      const report = await run('crm', undefined, state);
      expect(report.results.find((r) => r.method === 'POST')?.pass).toBe(false);
      expect(JSON.stringify(report)).not.toMatch(/secretResponse|private/);
    }
  }
});

it.each([
  ['pulse', 'pulse.people.none', 'baseline-denied'],
  ['wms', 'wms.list-picker-customers.client', 'candidate-allowed'],
  ['pulse', 'pulse.people.none', 'wrong-code'],
  ['wms', 'wms.list-picker-customers.client', 'leak'],
  ['pulse', 'pulse.import-history.supervisor', 'bad-streams'],
  ['pulse', 'pulse.import-history.supervisor', 'missing-streams'],
] as const)('fails %s %s for %s even with an approved decision', async (app, id, drift) => {
  mockServers(app, { drift });
  const report = await run(app);
  expect(report.results.filter((r) => !r.pass).map((r) => r.id)).toEqual([id]);
  expect(JSON.stringify(report)).not.toMatch(/private|@/);
});

const kitstakCrew = ['supervisor', 'viewer', 'payroll'];
const crewRoles = [
  ...kitstakCrew,
  'owner',
  'northwind-supervisor',
  'lead',
  'member1',
  'member2',
  'synthetic-admin',
  'org-viewer',
  'none',
];

it.each([
  ['baseline', undefined],
  ['baseline', 'V'],
  ['baseline', 'L'],
  ['candidate', undefined],
  ['candidate', 'L'],
] as const)('fails drift %s on %s for the Crew routes added since', async (archiveFault, state) => {
  mockServers('crew', { archiveFault, state });
  const report = await run('crew', undefined, state);
  const failed = report.results.filter((r) => !r.pass);
  expect(failed.map((r) => r.id.replace(/^[vl]\./, '')).sort()).toEqual(
    [
      ...crewRoles.flatMap((role) => [
        'crew.everything.' + role,
        'crew.agency-panel.' + role + '.missingagencyid',
        'crew.person-panel.' + role + (kitstakCrew.includes(role) ? '.visiblepersonid' : '.personid'),
      ]),
      'crew.person-panel.supervisor.hiddenpersonid',
    ].sort(),
  );
});

const projectRoles = ['owner', 'admin', 'member1', 'member2', 'member3', 'member4', 'viewer', 'guest'];
const newProjectReads = [
  'projects.program-work-orders',
  'projects.program-work-order',
  'projects.program-lines',
  'projects.program-plan',
  'projects.export-zip',
  'projects.customer-panel',
  'projects.project-panel',
];

it.each([
  ['baseline', undefined],
  ['baseline', 'V'],
  ['baseline', 'L'],
  ['candidate', undefined],
  ['candidate', 'L'],
] as const)('fails drift %s on %s for the seven Projects routes added since', async (archiveFault, state) => {
  mockServers('projects', { archiveFault, state });
  const report = await run('projects', undefined, state);
  const failed = report.results.filter((r) => !r.pass).map((r) => r.id.replace(/^[vl]\./, ''));
  expect(new Set(failed.map((id) => id.split('.').slice(0, 2).join('.')))).toEqual(new Set(newProjectReads));
  expect(failed).toHaveLength(56);
});

it('marks the seven new Projects routes as absent on the pinned baseline and holds the candidate to each role', async () => {
  mockServers('projects');
  const report = await run('projects');
  const added = report.results.filter((r) => newProjectReads.some((read) => r.id.startsWith(read + '.')));
  expect(added).toHaveLength(56);
  for (const r of added)
    expect(r).toMatchObject({
      pass: true,
      baselineRouteAbsent: true,
      baselineExpected: 404,
      baseline: { status: 404, code: null },
      candidate: { status: r.expected, code: r.expectedCode ?? null },
    });
  const archive = added.filter((r) => r.id.startsWith('projects.export-zip.'));
  expect(archive.map((r) => [r.role, r.expected])).toEqual(
    projectRoles.map((role) => [role, role === 'owner' || role === 'admin' ? 200 : 403]),
  );
  const panel = added.filter((r) => r.id.startsWith('projects.project-panel.'));
  // The project panel follows the project's visibility: a guest outside the project does not find it.
  expect(panel.map((r) => [r.role, r.expected])).toEqual(
    projectRoles.map((role) => [role, role === 'guest' ? 404 : 200]),
  );
  expect(
    added.filter((r) => !archive.includes(r) && !panel.includes(r)).every((r) => r.expected === 404),
  ).toBe(true);
  // The production dashboard and these seven, eight accounts each.
  expect(report.results.filter((r) => 'baselineRouteAbsent' in r)).toHaveLength(64);
});

it('marks the Crew archive as absent on the pinned baseline and holds the candidate to each role', async () => {
  mockServers('crew');
  const report = await run('crew');
  const archive = report.results.filter((r) => r.route === '/api/v1/export/everything.zip');
  expect(archive).toHaveLength(11);
  for (const r of archive)
    expect(r).toMatchObject({
      pass: true,
      baselineRouteAbsent: true,
      baselineExpected: 404,
      baseline: { status: 404, code: null },
      candidate: { status: r.expected, code: r.expectedCode ?? null },
    });
  expect(archive.map((r) => r.expected).sort()).toEqual([
    200, 200, 403, 403, 403, 404, 404, 404, 404, 404, 404,
  ]);
  // The archive and the two panels for eleven accounts, and the person outside the supervisor's sites.
  expect(report.results.filter((r) => 'baselineRouteAbsent' in r)).toHaveLength(34);
});

it('marks the Pulse client panel as absent on the pinned baseline and holds the candidate to each role', async () => {
  mockServers('pulse');
  const report = await run('pulse');
  const panel = report.results.filter((r) => r.route === '/api/v1/clients/:id/panel');
  expect(panel).toHaveLength(6);
  for (const r of panel)
    expect(r).toMatchObject({
      pass: true,
      baselineRouteAbsent: true,
      baseline: { status: 404, code: null },
      candidate: { status: r.expected, code: r.expectedCode },
    });
  // A person who sees money is told the client is not there; a supervisor and a person with no role are refused.
  expect(panel.map((r) => r.expected).sort()).toEqual([403, 403, 404, 404, 404, 404]);
  expect(report.results.filter((r) => 'baselineRouteAbsent' in r)).toHaveLength(6);
});

it.each([
  ['baseline', undefined],
  ['baseline', 'V'],
  ['baseline', 'L'],
  ['candidate', undefined],
  ['candidate', 'L'],
] as const)('fails drift %s on %s for the Ledger panels', async (archiveFault, state) => {
  mockServers('ledger', { archiveFault, state });
  const report = await run('ledger', undefined, state);
  const failed = report.results.filter((r) => !r.pass);
  expect(failed).toHaveLength(16);
  expect(new Set(failed.map((r) => r.route))).toEqual(
    new Set(['/api/v1/customers/:id/panel', '/api/v1/vendors/:id/panel']),
  );
});

it('marks the Ledger panels as absent on the pinned baseline and holds the candidate to each role', async () => {
  mockServers('ledger');
  const report = await run('ledger');
  const panels = report.results.filter((r) => r.route.endsWith('/panel'));
  expect(panels).toHaveLength(16);
  for (const r of panels)
    expect(r).toMatchObject({
      pass: true,
      baselineRouteAbsent: true,
      baseline: { status: 404, code: null },
      candidate: { status: r.expected, code: r.expectedCode },
    });
  expect(report.results.filter((r) => 'baselineRouteAbsent' in r)).toHaveLength(16);
});

it.each([
  ['allow', undefined, 1],
  ['allow', 'L', 8],
  ['malformed', undefined, 8],
  ['baseline', undefined, 8],
] as const)('fails dashboard drift %s on %s', async (productionFault, state, failed) => {
  mockServers('projects', { productionFault, state });
  const report = await run('projects', undefined, state);
  expect(report.failed).toBe(failed);
  expect(
    report.results.filter((r) => !r.pass).every((r) => r.route === '/api/v1/programs/:id/production'),
  ).toBe(true);
});

it('fails when the candidate refuses the program report on a view only plan and the baseline does not', async () => {
  mockServers('projects', { state: 'V', reportFault: 'candidate' });
  const report = await run('projects', undefined, 'V');
  expect(report.failed).toBe(8);
  const failed = report.results.filter((r) => !r.pass);
  expect(new Set(failed.map((r) => r.route))).toEqual(new Set(['/api/v1/programs/:id/report?format=csv']));
});
