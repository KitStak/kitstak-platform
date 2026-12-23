/**
 * AZ-23: taking access away works on the very next request. One person, one unchanged session,
 * one real route handler. Between calls the test changes only `core.member`: the role is removed,
 * the member is switched off (`deactivated:`), the member row is deleted. Only the sign in library
 * is replaced (it answers with the same session every time); the membership and role lookup is
 * the real one, against the database.
 */
import { createApiToken } from '@kitstak/db/api-tokens';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { DomainContext } from '@/server/domain/_shared';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';

const signedIn = vi.hoisted(() => ({ session: null as unknown }));
vi.mock('@/server/auth', () => ({
  auth: { api: { getSession: () => Promise.resolve(signedIn.session) } },
}));

const ready = await databaseReady();

describe.skipIf(!ready)('AZ-23 revocation takes effect on the next request (Projects)', () => {
  let org: TestOrg;
  let person: DomainContext;

  const call = async (): Promise<number> => {
    const { GET } = await import('@/app/api/v1/people/route');
    const response = await GET(new Request('http://localhost:3400/api/v1/people'), {
      params: Promise.resolve({}),
    });
    return response.status;
  };
  const setRole = (role: string) =>
    org.query('update core.member set role = $3 where organization_id = $1 and user_id = $2', [
      person.orgId,
      person.userId,
      role,
    ]);

  beforeAll(async () => {
    org = await createTestOrg('projects-revocation');
    person = await org.member('admin', 'Revocation Admin');
    signedIn.session = {
      user: { id: person.userId, name: person.userName, email: `${person.userId}@projects-test.example` },
      session: { activeOrganizationId: person.orgId },
    };
    // The first load of the route takes longer than one test may.
    await import('@/app/api/v1/people/route');
  }, 60_000);

  afterAll(async () => {
    await org?.destroy();
  });

  // Every Projects role may read the people list, so lowering admin to guest keeps this call
  // open by design. What is taken away here is the Projects role itself: a person left with
  // only the billing role has no seat in Projects.
  it('a removed role is refused with 403 on the next call', async () => {
    expect(await call()).toBe(200);
    await setRole('billing');
    expect(await call()).toBe(403);
    await setRole('admin');
    expect(await call()).toBe(200);
  });

  // CFG-10, N-9 of CONFIGURATION_MATRIX.md 4.3.
  it('N-9: an app taken away while the person is signed in is refused with 402 on the next call', async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    try {
      const give = () =>
        org.query(
          "insert into core.entitlements (org_id, module, status, source) values ($1, 'projects', 'active', 'manual')",
          [person.orgId],
        );
      const take = () =>
        org.query("delete from core.entitlements where org_id = $1 and module = 'projects'", [person.orgId]);
      await take();
      await give();
      expect(await call()).toBe(200);
      await take();
      expect(await call()).toBe(402);
      await give();
      expect(await call()).toBe(200);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  // CFG-10, N-5: only the CRM takes platform API tokens on its own routes. Plan, scope and role of a
  // token are in `agent/agent.db.test.ts`.
  it('N-5: a live platform API token opens the agent route and not a normal one: 401 with no session', async () => {
    const { db } = await import('@/server/db');
    const { token } = await createApiToken(db, {
      orgId: person.orgId,
      userId: person.userId,
      name: 'N-5',
      scopes: ['projects:write'],
      days: 7,
    });
    const headers = { authorization: `Bearer ${token}`, 'x-org-id': person.orgId };
    const session = signedIn.session;
    signedIn.session = null;
    try {
      const agent = await import('@/app/api/v1/agent/route');
      expect((await agent.GET(new Request('http://localhost:3400/api/v1/agent', { headers }))).status).toBe(
        200,
      );
      const { GET } = await import('@/app/api/v1/people/route');
      const response = await GET(
        new Request('http://localhost:3400/api/v1/people', {
          headers,
        }),
        { params: Promise.resolve({}) },
      );
      expect(response.status).toBe(401);
    } finally {
      signedIn.session = session;
    }
  });

  it('a deactivated member is refused with 403 on the next call', async () => {
    expect(await call()).toBe(200);
    await setRole('deactivated:admin');
    expect(await call()).toBe(403);
    await setRole('admin');
    expect(await call()).toBe(200);
  });

  it('a deleted member row is refused with 403 on the next call', async () => {
    expect(await call()).toBe(200);
    await org.query('delete from core.member where organization_id = $1 and user_id = $2', [
      person.orgId,
      person.userId,
    ]);
    expect(await call()).toBe(403);
  });
});
