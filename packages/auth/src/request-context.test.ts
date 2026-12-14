import { describe, expect, it } from 'vitest';
import {
  createRequestContext,
  activeOrgs,
  loginPath,
  pickActiveOrg,
  type MembershipRow,
} from './request-context';

type Role = 'owner' | 'member';
const parse = (raw: string): Role | null => {
  if (raw.startsWith('deactivated:')) return null;
  const parts = raw.split(',').map((part) => part.trim());
  if (parts.includes('owner')) return 'owner';
  return parts.includes('member') ? 'member' : null;
};

const row = (id: string, role: string): MembershipRow => ({ id, name: id, slug: id, logo: null, role });

describe('request context rules', () => {
  it('keeps active memberships only, with the raw role string', () => {
    const orgs = activeOrgs(
      [row('a', 'member,owner'), row('b', 'deactivated:member'), row('c', 'stranger'), row('d', 'member')],
      parse,
    );
    expect(orgs.map((org) => [org.id, org.role, org.roleString])).toEqual([
      ['a', 'owner', 'member,owner'],
      ['d', 'member', 'member'],
    ]);
  });

  it('picks the session org while still a member there, else the first', () => {
    const orgs = activeOrgs([row('a', 'member'), row('b', 'owner')], parse);
    expect(pickActiveOrg(orgs, 'b')?.id).toBe('b');
    expect(pickActiveOrg(orgs, 'gone')?.id).toBe('a');
    expect(pickActiveOrg(orgs, null)?.id).toBe('a');
    expect(pickActiveOrg([], 'a')).toBeNull();
  });

  it('keeps where the person was going on the sign in path', () => {
    expect(loginPath()).toBe('/login');
    expect(loginPath('/jobs/J-1?tab=cost')).toBe('/login?next=%2Fjobs%2FJ-1%3Ftab%3Dcost');
  });
});

it('distinguishes absent sessions from denied app access without changing nullable callers', async () => {
  const request = new Request('https://example.test/api');
  const denied = () => new Error('forbidden');
  const context = (role: string | null) =>
    createRequestContext({
      getSession: async () =>
        role
          ? {
              user: { id: 'qa', name: 'QA', email: 'qa@example.test' },
              session: { activeOrganizationId: 'a' },
            }
          : null,
      listMemberships: async () => [row('a', role ?? '')],
      parseOrgRole: parse,
      findUser: async () => null,
      sessionEnded: () => new Error('expired'),
    });
  expect(await context(null).getApiContext(request, denied)).toBeNull();
  for (const role of ['billing', 'warehouse', 'deactivated:owner']) {
    expect(await context(role).getApiContext(request)).toBeNull();
    await expect(context(role).getApiContext(request, denied)).rejects.toThrow('forbidden');
  }
  expect((await context('owner').getApiContext(request, denied))?.org.id).toBe('a');
});
