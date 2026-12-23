import { createServer } from 'node:http';
import { once } from 'node:events';
import { describe, it, expect } from 'vitest';
import { recordReads } from '../scripts/record-reads';
import { paired, pairedCi, type Manifest } from '../scripts/paired';

// Independent loopback processes are not needed for protocol tests. Two real listeners
// use disjoint cookie stores. Neither listener talks to KitStak or a database.
async function fixture(side: string) {
  const calls: string[] = [];
  const users = ['owner', 'viewer'];
  let status = 200;
  let errorCode = 'FORBIDDEN';
  let redirectFollowed = false;
  let successBody: unknown;
  const server = createServer((req, res) => {
    const role = users.find((name) => req.headers.cookie === 'session=' + side + '-' + name);
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    calls.push(req.method + ' ' + req.url);
    if (req.url === '/redirected') redirectFollowed = true;
    if (
      !role ||
      req.headers.origin !== 'http://' + req.headers.host ||
      req.headers['x-org-id'] !== 'org-' + side
    ) {
      send(401, { error: 'unauthorized' });
      return;
    }
    if (req.url === '/api/auth/get-session') {
      send(200, {
        user: { email: role + '@example.test' },
        session: { activeOrganizationId: 'org-' + side },
      });
      return;
    }
    if (successBody !== undefined) return send(200, successBody);
    if (status === 302) {
      res.writeHead(302, { location: '/redirected' });
      res.end();
    } else if (status !== 200) {
      send(status, { error: { code: errorCode, message: 'sensitive response text' } });
    } else if (req.url === '/api/v1/export/people.csv') {
      if (role === 'viewer') send(403, { error: { code: 'FORBIDDEN' } });
      else {
        res.writeHead(200, { 'content-type': 'text/csv' });
        res.end('sensitive csv');
      }
    } else if (req.url === '/api/search') {
      let data = '';
      req.on('data', (chunk) => {
        data += chunk;
      });
      req.on('end', () =>
        send(req.method === 'POST' && data === JSON.stringify({ q: 'matrix-fixture' }) ? 200 : 422, {
          ok: true,
          results: [],
        }),
      );
    } else
      send(200, { data: { crewRole: role, person: { id: 'synthetic-person' }, private: 'sensitive data' } });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('missing test port');
  return {
    origin: 'http://127.0.0.1:' + address.port,
    calls,
    followed: () => redirectFollowed,
    body: (value: unknown) => {
      successBody = value;
    },
    reply: (value: number, code = 'FORBIDDEN') => {
      status = value;
      errorCode = code;
    },
    close: () => {
      server.close();
      server.closeAllConnections();
    },
  };
}

async function setup() {
  const before = await fixture('baseline');
  const after = await fixture('candidate');
  const manifest: Manifest = {
    baseline: { revision: '1234567', origins: { crew: before.origin, portal: before.origin } },
    candidate: { revision: '1234568', origins: { crew: after.origin, portal: after.origin } },
    cases: [
      {
        id: 'crew.owner.me',
        route: 'crew.me',
        role: 'owner',
        plan: 'C-63',
        expected: 200,
        expectedCrewRole: 'owner',
      },
    ],
  };
  const env: Record<string, string> = {};
  for (const app of ['crew', 'portal'])
    for (const role of ['owner', 'viewer']) {
      const key = app.toUpperCase() + '_C_63_' + role.toUpperCase();
      env['T08_' + key + '_EMAIL'] = role + '@example.test';
      for (const side of ['baseline', 'candidate']) {
        const prefix = 'T08_' + side.toUpperCase() + '_' + key;
        env[prefix + '_COOKIE'] = 'session=' + side + '-' + role;
        env[prefix + '_ORG_ID'] = 'org-' + side;
      }
    }
  return { manifest, env, before, after };
}

describe('T-08 paired local HTTP protocol', { timeout: 60_000 }, () => {
  it('refuses CI warehouse lists without the hidden warehouse detail before making requests', async ({
    onTestFinished,
  }) => {
    const { manifest, env, before, after } = await setup();
    onTestFinished(() => {
      before.close();
      after.close();
    });
    manifest.baseline.origins.wms = before.origin;
    manifest.candidate.origins.wms = after.origin;
    manifest.cases = [
      { id: 'wms.warehouses.viewer', route: 'wms.warehouses', role: 'viewer', plan: 'C-63', expected: 200 },
    ];
    for (const [key, value] of Object.entries(env)) env[key.replace('_CREW_', '_WMS_')] = value;
    for (const id of [undefined, 'hidden'])
      await expect(pairedCi(manifest, env, id)).rejects.toThrow('Missing hidden warehouse comparison');
    expect(before.calls).toEqual([]);
    expect(after.calls).toEqual([]);
  });
  it('pairs live authenticated requests with raw statuses and emits only the reviewed metadata', async ({
    onTestFinished,
  }) => {
    const { manifest, env, before, after } = await setup();
    onTestFinished(() => {
      before.close();
      after.close();
    });
    manifest.cases.push(
      { id: 'crew.owner.export', route: 'crew.people', role: 'owner', plan: 'C-63', expected: 200 },
      {
        id: 'crew.viewer.export',
        route: 'crew.people',
        role: 'viewer',
        plan: 'C-63',
        expected: 403,
        expectedCode: 'FORBIDDEN',
      },
      { id: 'crew.owner.time', route: 'crew.time', role: 'owner', plan: 'C-63', expected: 200 },
      { id: 'portal.owner.search', route: 'portal.search', role: 'owner', plan: 'C-63', expected: 200 },
    );
    env.T08_CREW_OWNER_TIME_FIXTURE = 'synthetic-person';
    const report = await paired(manifest, env);
    expect(report).toMatchObject({ pairs: 5, failed: 0 });
    expect(report.results[2]).toMatchObject({
      baseline: { status: 403, code: 'FORBIDDEN' },
      candidate: { status: 403, code: 'FORBIDDEN' },
    });
    expect(before.calls).toEqual(after.calls);
    expect(before.calls).toContain('GET /api/v1/time/person?person=synthetic-person');
    expect(before.calls).toContain('POST /api/search');
    expect(JSON.stringify(report)).not.toMatch(
      /synthetic-person|session=|example.test|org-baseline|127\.0\.0\.1|sensitive/,
    );
  });
  it('fails on mismatches, identical invalid statuses, changed codes, redirects, or stale role labels', async ({
    onTestFinished,
  }) => {
    const { manifest, env, before, after } = await setup();
    onTestFinished(() => {
      before.close();
      after.close();
    });
    for (const status of [302, 401, 402, 403, 404, 422, 500]) {
      after.reply(status);
      const report = await paired(manifest, env);
      expect(report.failed).toBe(1);
      expect(report.results[0]?.candidate.status).toBe(status);
    }
    expect(after.followed()).toBe(false);
    before.reply(500);
    expect((await paired(manifest, env)).failed).toBe(1);
    before.reply(200);
    after.reply(200);
    manifest.cases[0]!.expectedCrewRole = 'viewer';
    expect((await paired(manifest, env)).failed).toBe(1);
    manifest.cases = [{ id: 'locked', role: 'owner', plan: 'C-63', route: 'crew.me', expected: 402 }];
    before.reply(402, 'plan.read_only');
    after.reply(402, 'NOT_ENTITLED');
    expect((await paired(manifest, env)).failed).toBe(1);
  });
  it('rejects a 200 with a non-object, missing payload, or failure envelope on both sides', async ({
    onTestFinished,
  }) => {
    const { manifest, env, before, after } = await setup();
    onTestFinished(() => {
      before.close();
      after.close();
    });
    manifest.cases = [{ id: 'search', role: 'owner', plan: 'C-63', route: 'portal.search', expected: 200 }];
    before.body({ ok: true, results: [] });
    after.body({ ok: true, results: [], failed: ['crew'] });
    expect((await paired(manifest, env)).failed).toBe(1);
    manifest.cases = [{ id: 'time', role: 'owner', plan: 'C-63', route: 'crew.time', expected: 200 }];
    env.T08_TIME_FIXTURE = 'synthetic';
    for (const body of [
      null,
      [],
      true,
      'ok',
      {},
      { data: null },
      { success: false, data: {} },
      { ok: false, data: {} },
      { error: 'no', data: {} },
    ]) {
      before.body(body);
      after.body(body);
      const result = await paired(manifest, env);
      expect(result.failed).toBe(1);
      expect(result.results[0]?.candidate).toMatchObject({ status: 200, pass: false });
    }
  });
  it('refuses unsafe targets, invalid cases, missing credentials and unrelated sessions', async ({
    onTestFinished,
  }) => {
    const { manifest, env, before, after } = await setup();
    onTestFinished(() => {
      before.close();
      after.close();
    });
    for (const origin of [
      'https://example.test',
      'http://127.0.0.1:1111@external.test',
      'http://localhost:8888',
      before.origin,
      after.origin + '/path',
    ]) {
      manifest.candidate.origins.crew = origin;
      await expect(paired(manifest, env)).rejects.toThrow();
    }
    manifest.candidate.origins.crew = after.origin;
    const sample = manifest.cases[0]!;
    for (const route of Object.keys(recordReads) as (keyof typeof recordReads)[]) {
      await expect(
        paired({ ...manifest, cases: [{ ...sample, route, expectedCrewRole: undefined }] }, env),
      ).rejects.toThrow(
        'format' in recordReads[route] && recordReads[route].format === 'zip'
          ? 'Archive export requires the disposable CI fixture'
          : 'Record comparison requires the disposable CI fixture',
      );
    }
    for (const cases of [
      [],
      [sample, sample],
      [{ ...sample, plan: 'unknown' }],
      [{ ...sample, route: '//example.test' }],
      [{ ...sample, route: 'crm.guestTeam' }],
      [{ ...sample, expected: 422 }],
    ]) {
      await expect(paired({ ...manifest, cases: cases as Manifest['cases'] }, env)).rejects.toThrow();
    }
    await expect(paired(manifest, { ...env, CONFIG_MATRIX_ENVIRONMENT: 'production' })).rejects.toThrow();
    await expect(paired(manifest, {})).rejects.toThrow();
    expect(before.calls).toEqual([]);
    expect(after.calls).toEqual([]);
    await expect(
      paired(manifest, { ...env, T08_BASELINE_CREW_C_63_OWNER_COOKIE: 'session=baseline-viewer' }),
    ).rejects.toThrow(/Session/);
    expect(before.calls).toEqual(['GET /api/auth/get-session']);
    expect(after.calls).toEqual([]);
  });
});
