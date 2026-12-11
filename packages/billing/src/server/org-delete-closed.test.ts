/**
 * F-120: no one deletes an organization, owners included. Deleting the `core.organization` row
 * cascades through every app with no export and no restore, and the old guard only asked for a
 * canceled Stripe plan, so an organization on a manual grant or a trial could be wiped by its owner.
 *
 * The refusal is part of every auth instance (`createAuth` mounts it), so this builds one the way
 * the apps do, with the billing organization options, and tries each way in:
 *
 *  - the HTTP endpoint every app mounts under `api/auth/[...all]`,
 *  - the same path with a trailing slash,
 *  - `auth.api.deleteOrganization`, for server code.
 *
 * Each is refused, and the organization and the rows that hang off it are all still there.
 *
 * Runs against the local dev Postgres. Skipped when it is not reachable.
 */
import { afterAll, describe, expect, it, vi } from 'vitest';
import { createAuth, ORG_DELETE_CLOSED_CODE, ORG_DELETE_CLOSED_MESSAGE } from '@kitstak/auth';
import * as schema from '@kitstak/db/schema';
import { drizzle } from 'drizzle-orm/node-postgres';
import { openTestDb } from '../testing/db';
import { billingOrganizationOptions } from './auth-hooks';

const { pool, db, available } = await openTestDb();
vi.setConfig({ testTimeout: 60_000 });

const ORIGIN = 'http://localhost:3300';
const SECRET = 'org-delete-closed-test-secret-org-delete-closed';
const PASSWORD = 'Harbor-Lantern-delete-42!';
const users: string[] = [];
const orgs: string[] = [];

afterAll(async () => {
  if (available) {
    if (orgs.length > 0) await pool.query(`delete from core.organization where id = any($1::uuid[])`, [orgs]);
    if (users.length > 0) await pool.query(`delete from core."user" where id = any($1::uuid[])`, [users]);
    await pool.query(`delete from core.rate_limit where key like '%kitstak-test.example%'`);
  }
  await pool.end().catch(() => undefined);
});

describe.skipIf(!available)('deleting an organization is closed for everyone', () => {
  const auth = createAuth({
    db: drizzle(pool, { schema }),
    schema,
    secret: SECRET,
    baseURL: ORIGIN,
    trustedOrigins: [ORIGIN],
    organization: billingOrganizationOptions({
      db,
      portalUrl: ORIGIN,
      allowAll: () => true,
      inviteSecret: SECRET,
    }),
  });

  let caller = 0;
  async function call(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    cookie?: string,
  ): Promise<{ status: number; json: Record<string, unknown>; cookie: string | null }> {
    caller += 1;
    const response = await auth.handler(
      new Request(`${ORIGIN}/api/auth${path}`, {
        method,
        headers: {
          'content-type': 'application/json',
          origin: ORIGIN,
          'x-forwarded-for': `198.51.100.${(caller % 250) + 1}`,
          ...(cookie ? { cookie } : {}),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
    const text = await response.text();
    let json: Record<string, unknown> = {};
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      json = { text };
    }
    const setCookie =
      response.headers.getSetCookie().find((line) => line.startsWith('kitstak.session_token=')) ?? null;
    return { status: response.status, json, cookie: setCookie ? (setCookie.split(';')[0] ?? null) : null };
  }

  /**
   * A signed in owner of a new organization with no Stripe plan (the case the old guard let
   * through), an open invite and a WMS tenant row, all of which a delete would cascade away.
   */
  async function ownerWithOrg(): Promise<{ cookie: string; orgId: string; userId: string }> {
    const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const email = `del-${tag}@kitstak-test.example`;
    const made = await call('POST', '/sign-up/email', { name: 'Maya Chen', email, password: PASSWORD });
    expect(made.status, 'sign up').toBe(200);
    const userId = (made.json.user as { id: string }).id;
    users.push(userId);
    const cookie = made.cookie ?? '';
    const org = await call(
      'POST',
      '/organization/create',
      { name: `Del ${tag}`, slug: `del-${tag}` },
      cookie,
    );
    expect(org.status, 'create organization').toBe(200);
    const orgId = org.json.id as string;
    orgs.push(orgId);
    await pool.query(
      `insert into core.invitation (organization_id, email, role, status, expires_at, inviter_id)
       values ($1, $2, 'member', 'pending', now() + interval '7 days', $3)`,
      [orgId, `invitee-${tag}@kitstak-test.example`, userId],
    );
    await pool.query(`insert into core.wms_tenants (org_id, schema_name) values ($1, $2)`, [
      orgId,
      `wms_${orgId.replaceAll('-', '')}`,
    ]);
    return { cookie, orgId, userId };
  }

  async function expectOrgIntact(orgId: string, ownerId: string): Promise<void> {
    const { rows } = await pool.query<{ orgs: number; owners: number; invites: number; tenants: number }>(
      `select
         (select count(*)::int from core.organization where id = $1) as orgs,
         (select count(*)::int from core.member where organization_id = $1 and user_id = $2 and role = 'owner') as owners,
         (select count(*)::int from core.invitation where organization_id = $1) as invites,
         (select count(*)::int from core.wms_tenants where org_id = $1) as tenants`,
      [orgId, ownerId],
    );
    expect(rows[0]).toEqual({ orgs: 1, owners: 1, invites: 1, tenants: 1 });
  }

  it('says it in one plain sentence', () => {
    expect(ORG_DELETE_CLOSED_MESSAGE).toBe(
      'To close this organization, contact KitStak support. Your data is kept until then.',
    );
  });

  it('HTTP: the owner of an organization with no plan is refused, and nothing is deleted', async () => {
    const { cookie, orgId, userId } = await ownerWithOrg();
    const refused = await call('POST', '/organization/delete', { organizationId: orgId }, cookie);
    expect(refused.status).toBe(403);
    expect(refused.json).toMatchObject({ code: ORG_DELETE_CLOSED_CODE, message: ORG_DELETE_CLOSED_MESSAGE });
    await expectOrgIntact(orgId, userId);
    // The owner is still in the organization and can still read it.
    const full = await call(
      'GET',
      `/organization/get-full-organization?organizationId=${orgId}`,
      undefined,
      cookie,
    );
    expect(full.status).toBe(200);
    expect(full.json.id).toBe(orgId);
  });

  it('HTTP: the same path with a trailing slash deletes nothing', async () => {
    const { cookie, orgId, userId } = await ownerWithOrg();
    const refused = await call('POST', '/organization/delete/', { organizationId: orgId }, cookie);
    expect(refused.status).toBeGreaterThanOrEqual(400);
    await expectOrgIntact(orgId, userId);
  });

  it('server API: auth.api.deleteOrganization is refused for the owner, and nothing is deleted', async () => {
    const { cookie, orgId, userId } = await ownerWithOrg();
    const headers = new Headers({ cookie, origin: ORIGIN });
    const refused = await auth.api
      .deleteOrganization({ body: { organizationId: orgId }, headers })
      .catch((error: unknown) => error);
    expect(refused).toMatchObject({
      status: 'FORBIDDEN',
      body: { code: ORG_DELETE_CLOSED_CODE, message: ORG_DELETE_CLOSED_MESSAGE },
    });
    await expectOrgIntact(orgId, userId);
  });
});
