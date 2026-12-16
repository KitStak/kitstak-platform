import { afterEach, expect, it, vi } from 'vitest';
import { compareCi } from '../scripts/ci-paired';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const run = (app: string) => compareCi(app, '123abcd', '456abcd');

it('validates the job before attempting a demo login', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  await expect(run('https://example.test')).rejects.toThrow();
  await expect(run('constructor')).rejects.toThrow();
  await expect(compareCi('crew', '123abcd', '123abcd')).rejects.toThrow();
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

function mockServers(options: { wrongUser?: boolean; unexpectedError?: boolean } = {}) {
  const identities = new Map<string, string>();
  const roles = new Set<string>();
  vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
    const { origin, pathname, port } = new URL(input);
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
      const slug = email.startsWith('warehouse-') ? 'kitstak' : 'northwind-robotics';
      expect(JSON.parse(String(init.body))).toEqual({ organizationSlug: slug });
      identities.set(cookie + '-fresh', email);
      identities.delete(cookie);
      return Response.json({ id: org, slug }, { headers: { 'set-cookie': cookie + '-fresh; Path=/' } });
    }
    expect(headers.get('x-org-id')).toBe(org);
    if (pathname === '/api/auth/get-session') {
      return Response.json({
        user: { email: options.wrongUser ? 'wrong@example.test' : email },
        session: { activeOrganizationId: org },
      });
    }
    roles.add(email.split('@')[0]!);
    const owner = email.startsWith('maya@');
    const denied =
      (pathname === '/api/warehouses' && owner) ||
      (!owner && ['/api/v1/jobs', '/api/v1/invoices', '/api/v1/export/people.csv'].includes(pathname));
    if (denied)
      return Response.json(
        { error: { code: options.unexpectedError ? 'secretResponse' : 'FORBIDDEN' } },
        { status: 403 },
      );
    if (pathname === '/api/search') return Response.json({ ok: true, results: [] });
    if (pathname.endsWith('.csv'))
      return new Response('private csv', { headers: { 'content-type': 'text/csv' } });
    return Response.json({ data: { crewRole: owner ? 'owner' : 'none', private: 'private data' } });
  });
  return roles;
}

it.each(['wms', 'portal', 'crm', 'projects', 'pulse', 'crew', 'ledger'])(
  'uses isolated demo sessions for %s',
  async (app) => {
    const roles = mockServers();
    const report = await run(app);
    expect(report.failed).toBe(0);
    expect(report.pairs).toBe(app === 'crew' ? 4 : 2);
    expect(roles.size).toBe(2);
    expect(report.results.every((r) => r.app === app && r.plan === 'C-63')).toBe(true);
    expect(JSON.stringify(report)).not.toMatch(/@|private|fixture-|127\.0\.0\.1/);
  },
);

it('refuses mismatched identities', async () => {
  mockServers({ wrongUser: true });
  await expect(run('pulse')).rejects.toThrow('Session does not match');
});

it('fails unexpected denial codes without copying them into the report', async () => {
  mockServers({ unexpectedError: true });
  const report = await run('ledger');
  expect(report.failed).toBe(1);
  expect(JSON.stringify(report)).not.toContain('secretResponse');
});
