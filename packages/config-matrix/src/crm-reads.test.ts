import { describe, expect, it } from 'vitest';
import { crmChecks, crmReads, validCrmRead } from '../scripts/crm-reads';
import { crmMock } from './crm-mock';

const fixtures = {
  maya: 'owner',
  daniel: 'admin',
  sofia: 'member1',
  liam: 'member2',
  hannah: 'member3',
  ethan: 'member4',
  aisha: 'viewer',
  lucas: 'guest',
};
const request = (alias: string, path: string, method = 'GET') =>
  crmMock({
    url: new URL(path, 'http://127.0.0.1:3000'),
    email: alias + '@northwind-robotics.example',
    org: 'org',
    init: { method },
    records: {},
  });

describe('Northwind CRM read comparisons', () => {
  it('uses only fixed GETs, without setup tracking, trash sweeps, exports or privileged credentials', () => {
    const paths = Object.values(crmReads).map((r) => r.path);
    expect(paths).toHaveLength(21);
    expect(new Set(paths).size).toBe(21);
    for (const r of Object.values(crmReads)) {
      expect(r.app).toBe('crm');
      expect(r.permission).toMatch(/^[a-z]+:(read|update)$/);
      expect(r).not.toHaveProperty('method');
      expect(r.path).toMatch(/^\/api\/v1\//);
      expect(r.path).not.toMatch(
        /:id|token|session|auth|stream|export|setup-guide|trash|cron|public|https?:|\.\./,
      );
    }
  });
  it('requires the profile to match the signed-in account and workspace role', async () => {
    const { data } = await request('sofia', '/api/v1/profile').json();
    expect(validCrmRead('crm.profile', data, 'liam@northwind-robotics.example', 'member1')).toBe(false);
    expect(validCrmRead('crm.profile', data, 'sofia@northwind-robotics.example', 'admin')).toBe(false);
  });
  it.each(Object.entries(fixtures))(
    'checks every fixed route for %s (%s) against independent statuses and response shapes',
    async (alias, role) => {
      const checks = crmChecks(role);
      expect(checks.map(([route]) => route)).toEqual(Object.keys(crmReads));
      const denied = checks.filter(([, status]) => status === 403).map(([route]) => route);
      const expected = ['owner', 'admin'].includes(role) ? [] : ['crm.admin-audit', 'crm.admin-users'];
      if (role === 'guest')
        expected.push('crm.automation-usage', 'crm.dashboard-sources', 'crm.dashboards', 'crm.folder-icons');
      expect(denied).toEqual(expected);
      for (const [route, status, fixture] of checks) {
        expect(fixture).toBeUndefined();
        const response = request(alias, crmReads[route as keyof typeof crmReads].path);
        expect(response.status, route).toBe(status);
        const body = await response.json();
        if (status === 200)
          expect(validCrmRead(route, body.data, alias + '@northwind-robotics.example', role), route).toBe(
            true,
          );
        else expect(body).toEqual({ error: { code: 'FORBIDDEN' } });
      }
    },
  );
  it('rejects unknown roles, rewritten requests and unexpected response envelopes', () => {
    expect(() => crmChecks('member')).toThrow();
    expect(() => request('unknown', '/api/v1/profile')).toThrow();
    expect(() => request('maya', '/api/v1/admin/users', 'POST')).toThrow();
    expect(() => request('maya', '/api/v1/search?q=unbounded')).toThrow();
    expect(validCrmRead('crm.new', [])).toBe(false);
    for (const route of Object.keys(crmReads)) {
      for (const body of [null, undefined, 1, 'failed', [{}], { error: { code: 'FORBIDDEN' } }])
        expect(validCrmRead(route, body), route).toBe(false);
    }
  });
  it('rejects inconsistent CRM record kinds, unlinked records, missing identities and invalid counts', () => {
    expect(validCrmRead('crm.contacts', { kind: 'accounts', board: null, rows: [] })).toBe(false);
    expect(
      validCrmRead('crm.accounts', { kind: 'accounts', board: null, rows: [{ id: 'x', name: 'x' }] }),
    ).toBe(false);
    expect(validCrmRead('crm.admin-users', { users: [], invitations: [] })).toBe(false);
    expect(validCrmRead('crm.profile', { user: { id: 'u' }, role: 'owner', prefs: {} })).toBe(false);
    expect(validCrmRead('crm.unread', { unreadCount: -1 })).toBe(false);
    expect(validCrmRead('crm.unread', { unreadCount: 1.1 })).toBe(false);
  });
});
