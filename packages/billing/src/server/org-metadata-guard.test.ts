/**
 * The organization metadata guard is part of every auth instance (`createAuth` mounts it), so an
 * app that adds no hooks of its own, like the WMS, still never writes or shows the private
 * `kitstak` section through the shared organization endpoints.
 *
 * Runs against the local dev Postgres. Skipped when it is not reachable.
 */
import { afterAll, describe, expect, it, vi } from 'vitest';
import { createAuth } from '@kitstak/auth';
import * as schema from '@kitstak/db/schema';
import { drizzle } from 'drizzle-orm/node-postgres';
import { openTestDb } from '../testing/db';
import { billingOrganizationOptions } from './auth-hooks';

const { pool, db, available } = await openTestDb();
vi.setConfig({ testTimeout: 60_000 });

const ORIGIN = 'http://localhost:3300';
const SECRET = 'org-metadata-guard-test-secret-org-metadata-guard';
const PASSWORD = 'Harbor-Lantern-metadata-42!';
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

describe.skipIf(!available)('organization metadata through the shared auth endpoints', () => {
  // No app hooks at all: the guard has to come from createAuth itself.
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
          'x-forwarded-for': `203.0.113.${(caller % 250) + 1}`,
          ...(cookie ? { cookie } : {}),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
    const text = await response.text();
    const setCookie =
      response.headers.getSetCookie().find((line) => line.startsWith('kitstak.session_token=')) ?? null;
    return {
      status: response.status,
      json: text ? (JSON.parse(text) as Record<string, unknown>) : {},
      cookie: setCookie ? (setCookie.split(';')[0] ?? null) : null,
    };
  }

  /** A signed in owner of a new organization whose metadata holds a `kitstak` section. */
  async function ownerWithOrg(): Promise<{ cookie: string; orgId: string }> {
    const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const email = `meta-${tag}@kitstak-test.example`;
    const made = await call('POST', '/sign-up/email', { name: 'Maya Chen', email, password: PASSWORD });
    expect(made.status, 'sign up').toBe(200);
    users.push((made.json.user as { id: string }).id);
    const cookie = made.cookie ?? '';
    const org = await call(
      'POST',
      '/organization/create',
      { name: `Meta ${tag}`, slug: `meta-${tag}` },
      cookie,
    );
    expect(org.status, 'create organization').toBe(200);
    const orgId = org.json.id as string;
    orgs.push(orgId);
    await pool.query(`update core.organization set metadata = $2 where id = $1`, [
      orgId,
      JSON.stringify({ brand: 'blue', kitstak: { settings: { ipAllowList: ['192.0.2.1'] } } }),
    ]);
    return { cookie, orgId };
  }

  it('refuses a metadata write on update, even from the owner', async () => {
    const { cookie, orgId } = await ownerWithOrg();
    const update = await call(
      'POST',
      '/organization/update',
      { organizationId: orgId, data: { metadata: { kitstak: { settings: {} } } } },
      cookie,
    );
    expect(update.status).toBe(403);
    const { rows } = await pool.query<{ metadata: string }>(
      `select metadata from core.organization where id = $1`,
      [orgId],
    );
    expect(JSON.parse(rows[0]!.metadata).kitstak.settings.ipAllowList).toEqual(['192.0.2.1']);
  });

  it('refuses a new organization that brings its own kitstak section', async () => {
    const { cookie } = await ownerWithOrg();
    const tag = Math.random().toString(36).slice(2, 8);
    const created = await call(
      'POST',
      '/organization/create',
      { name: `Meta ${tag}`, slug: `meta-x-${tag}`, metadata: { kitstak: { settings: {} } } },
      cookie,
    );
    expect(created.status).toBe(403);
  });

  it('never shows the kitstak section, and keeps the other keys', async () => {
    const { cookie, orgId } = await ownerWithOrg();
    const full = await call(
      'GET',
      `/organization/get-full-organization?organizationId=${orgId}`,
      undefined,
      cookie,
    );
    expect(full.status).toBe(200);
    const metadata = full.json.metadata;
    const parsed =
      typeof metadata === 'string' ? (JSON.parse(metadata) as Record<string, unknown>) : metadata;
    expect(parsed).toEqual({ brand: 'blue' });
    expect(JSON.stringify(full.json)).not.toContain('ipAllowList');
  });
});
