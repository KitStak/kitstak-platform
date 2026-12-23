/**
 * AZ-23: taking access away works on the very next request. One person, one unchanged session,
 * one real route handler. Between calls the test changes only `core.member`: the role is removed,
 * the member is switched off (`deactivated:`), the member row is deleted. Only the sign in library
 * is replaced (it answers with the same session every time); the membership and role lookup is
 * the real one, against the database.
 */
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
