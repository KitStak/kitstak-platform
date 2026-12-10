import { beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({
  headers: new Headers({ cookie: 'session=page' }),
  redirects: [] as string[],
}));

vi.mock('react', () => ({ cache: <T>(fn: T): T => fn }));
vi.mock('next/headers', () => ({ headers: async () => nav.headers }));
vi.mock('next/navigation', () => ({
  redirect: (path: string): never => {
    nav.redirects.push(path);
    throw new Error(`redirect ${path}`);
  },
}));

import { createRequestContext, type MembershipRow, type RequestSession } from './request-context';

type Role = 'owner' | 'member';

class SessionEnded extends Error {}

const people = {
  ann: { id: 'ann', name: 'Ann', email: 'ann@example.com', image: null },
};

/** Ann is an owner in Acme, a member in Bolt and deactivated in Cove. */
const memberships: Record<string, MembershipRow[]> = {
  ann: [
    { id: 'acme', name: 'Acme', slug: 'acme', logo: null, role: 'owner' },
    { id: 'bolt', name: 'Bolt', slug: 'bolt', logo: null, role: 'member' },
    { id: 'cove', name: 'Cove', slug: 'cove', logo: null, role: 'deactivated:member' },
  ],
};

let session: RequestSession | null = null;

function signedIn(activeOrganizationId: string | null): RequestSession {
  return { user: people.ann, session: { activeOrganizationId } };
}

const context = createRequestContext<Role, RequestSession>({
  getSession: async () => session,
  listMemberships: async (userId) => memberships[userId] ?? [],
  findUser: async (userId) => people[userId as keyof typeof people] ?? null,
  parseOrgRole: (raw) => (raw === 'owner' || raw === 'member' ? raw : null),
  sessionEnded: () => new SessionEnded('Your session ended.'),
});

beforeEach(() => {
  session = null;
  nav.redirects.length = 0;
});

describe('tokenContext', () => {
  it('acts only in the token org, with no other org of the owner', async () => {
    const result = await context.tokenContext('ann', 'bolt');
    expect(result?.org.id).toBe('bolt');
    expect(result?.orgRole).toBe('member');
    expect(result?.orgs.map((org) => org.id)).toEqual(['bolt']);
    expect(result?.session).toBeNull();
  });

  it('is null in an org the owner is not in, even when they are in others', async () => {
    expect(await context.tokenContext('ann', 'zeta')).toBeNull();
  });

  it('is null in an org where the owner is deactivated', async () => {
    expect(await context.tokenContext('ann', 'cove')).toBeNull();
  });

  it('is null when the owner no longer exists', async () => {
    expect(await context.tokenContext('gone', 'acme')).toBeNull();
  });
});

describe('getContext', () => {
  it('is null when signed out', async () => {
    expect(await context.getContext()).toBeNull();
  });

  it('uses the session org while the person is an active member there', async () => {
    session = signedIn('bolt');
    const result = await context.getContext();
    expect(result?.org.id).toBe('bolt');
    expect(result?.orgs.map((org) => org.id)).toEqual(['acme', 'bolt']);
  });

  it('falls back to the first active org when the session org is not theirs or is deactivated', async () => {
    session = signedIn('zeta');
    expect((await context.getContext())?.org.id).toBe('acme');
    session = signedIn('cove');
    expect((await context.getContext())?.org.id).toBe('acme');
  });

  it('reads the request headers in route handlers', async () => {
    const seen: Headers[] = [];
    const api = createRequestContext<Role, RequestSession>({
      getSession: async (requestHeaders) => {
        seen.push(requestHeaders);
        return signedIn('acme');
      },
      listMemberships: async (userId) => memberships[userId] ?? [],
      findUser: async () => null,
      parseOrgRole: (raw) => (raw === 'owner' || raw === 'member' ? raw : null),
      sessionEnded: () => new SessionEnded('Your session ended.'),
    });
    const request = new Request('https://example.com/api', { headers: { cookie: 'session=api' } });
    expect((await api.getApiContext(request))?.org.id).toBe('acme');
    expect(seen[0]?.get('cookie')).toBe('session=api');
  });
});

describe('requirePageContext', () => {
  it('sends a signed out person to sign in, keeping where they were going', async () => {
    await expect(context.requirePageContext('/jobs?tab=open')).rejects.toThrow('redirect');
    expect(nav.redirects).toEqual(['/login?next=%2Fjobs%3Ftab%3Dopen']);
  });

  it('sends a person with no active org to /no-workspace', async () => {
    session = { user: { ...people.ann, id: 'nobody' }, session: { activeOrganizationId: null } };
    await expect(context.requirePageContext()).rejects.toThrow('redirect');
    expect(nav.redirects).toEqual(['/no-workspace']);
  });

  it('returns the context when signed in', async () => {
    session = signedIn('acme');
    expect((await context.requirePageContext())?.org.id).toBe('acme');
    expect(nav.redirects).toEqual([]);
  });
});

describe('requireActionContext', () => {
  it("throws the app's own error when there is no context", async () => {
    await expect(context.requireActionContext()).rejects.toBeInstanceOf(SessionEnded);
  });

  it('returns the context when signed in', async () => {
    session = signedIn('bolt');
    expect((await context.requireActionContext()).org.id).toBe('bolt');
  });
});
