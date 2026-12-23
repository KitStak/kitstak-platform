/**
 * AZ-23: taking access away works on the very next request (Portal). One person, one unchanged
 * session, one real route handler: `GET /api/search/recent`, which lists what the person opened
 * lately in the active organization. The Portal answers a person with no seat with an empty list
 * (200), not an error, so that is what each case asserts. Between calls the test changes only
 * `core.member`. The sign in library is replaced (it answers with the same session every time) and
 * the plan is fixed; the membership and role lookup is the real one, against the database.
 */
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const connectionString = process.env.DATABASE_URL;
if (!connectionString && (process.env.CI === 'true' || process.env.REQUIRE_DB === '1'))
  throw new Error('Portal revocation tests require DATABASE_URL');

const signedIn = vi.hoisted(() => ({ session: null as unknown }));
vi.mock('@/server/auth', () => ({
  auth: { api: { getSession: () => Promise.resolve(signedIn.session) } },
}));
vi.mock('@/server/entitlements', () => ({
  getOrgPlan: async () => ({ controls: { search: true }, modules: [] }),
}));
vi.mock('@/server/billing/context', () => ({ getBillingContext: async () => null }));

interface Answer {
  readonly status: number;
  readonly titles: readonly string[];
}

describe.skipIf(!connectionString)('AZ-23 revocation takes effect on the next request (Portal)', () => {
  const pool = new pg.Pool({ connectionString, max: 2 });
  const orgId = randomUUID();
  const userId = randomUUID();

  const call = async (): Promise<Answer> => {
    const { GET } = await import('@/app/api/search/recent/route');
    const response = await GET(new Request('http://localhost:3300/api/search/recent'));
    const body = (await response.json()) as { results: { title: string }[] };
    return { status: response.status, titles: body.results.map((row) => row.title) };
  };
  const seat = (role: string) =>
    pool.query(
      'insert into core.member(id,organization_id,user_id,role,created_at) values ($1,$2,$3,$4,now())',
      [randomUUID(), orgId, userId, role],
    );
  const setRole = (role: string) =>
    pool.query('update core.member set role = $3 where organization_id = $1 and user_id = $2', [
      orgId,
      userId,
      role,
    ]);
  const open = { status: 200, titles: ['Your account'] };
  const shut = { status: 200, titles: [] };

  beforeAll(async () => {
    await pool.query(
      "insert into core.organization(id,name,slug,created_at) values ($1,'Revocation',$2,now())",
      [orgId, `portal-revocation-${orgId.slice(0, 8)}`],
    );
    await pool.query(
      'insert into core."user"(id,name,email,email_verified,created_at,updated_at) values ($1,$2,$3,true,now(),now())',
      [userId, 'Revocation Member', `${userId}@portal-test.example`],
    );
    await seat('member');
    await pool.query(
      "insert into core.search_pick(org_id,user_id,href,app,kind,title) values ($1,$2,'/settings/account','portal','page','Your account')",
      [orgId, userId],
    );
    signedIn.session = { user: { id: userId }, session: { activeOrganizationId: orgId } };
  }, 60_000);

  afterAll(async () => {
    await pool.query('delete from core.organization where id = $1', [orgId]);
    await pool.query('delete from core."user" where id = $1', [userId]);
    await pool.end();
  });

  it('a removed role gets an empty list on the next call', async () => {
    expect(await call()).toEqual(open);
    await setRole('billing');
    expect(await call()).toEqual(shut);
    await setRole('member');
    expect(await call()).toEqual(open);
  }, 60_000);

  it('a deactivated member gets an empty list on the next call', async () => {
    expect(await call()).toEqual(open);
    await setRole('deactivated:member');
    expect(await call()).toEqual(shut);
    await setRole('member');
    expect(await call()).toEqual(open);
  }, 60_000);

  it('a deleted member row gets an empty list on the next call', async () => {
    expect(await call()).toEqual(open);
    await pool.query('delete from core.member where organization_id = $1 and user_id = $2', [orgId, userId]);
    expect(await call()).toEqual(shut);
  }, 60_000);
});
