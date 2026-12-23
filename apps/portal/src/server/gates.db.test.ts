/**
 * DYN-18, DYN-21 and DYN-23 in the Portal, through the real route handler and server actions
 * against the database. The Portal's own table and report is the billing activity (the page and its
 * CSV file read the same rows), and its workflow is the plan and the billing details.
 *
 *  - DYN-18 and DYN-23: only a person who may see billing gets the rows, only of the organization
 *    they are in, and nobody else gets a byte.
 *  - DYN-21: a step is refused without the right to manage billing and when the plan is not in a
 *    state that allows it, and a refused step stores nothing.
 *
 * The Portal has no plan gate of its own: billing has to work while every app is view only. Only
 * the sign in library and the Next.js request are replaced. Membership, roles and billing access
 * are the real reads.
 */
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { RenderedOrgId } from '@/server/billing/org-scope';

const connectionString = process.env.DATABASE_URL;
if (!connectionString && (process.env.CI === 'true' || process.env.REQUIRE_DB === '1'))
  throw new Error('Portal gate tests require DATABASE_URL');

const signedIn = vi.hoisted(() => ({ session: null as unknown }));
vi.mock('@/server/auth', () => ({
  auth: { api: { getSession: () => Promise.resolve(signedIn.session) } },
}));
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));

const NO_ACCESS = ['member', 'viewer', 'deactivated:owner'] as const;
const DETAILS = {
  billingEmail: 'changed@portal-test.example',
  companyName: 'Changed',
  address: {},
  taxIdType: null,
  taxIdValue: null,
};

describe.skipIf(!connectionString)('Portal gates on the billing activity and plan steps', () => {
  const pool = new pg.Pool({ connectionString, max: 2 });
  const orgId = randomUUID();
  const otherId = randomUUID();
  const users = new Map<string, string>();

  const person = async (org: string, role: string) => {
    const id = randomUUID();
    await pool.query(
      'insert into core."user"(id,name,email,email_verified,created_at,updated_at) values ($1,$2,$3,true,now(),now())',
      [id, `Gate ${role}`, `${id}@portal-test.example`],
    );
    await pool.query(
      'insert into core.member(id,organization_id,user_id,role,created_at) values ($1,$2,$3,$4,now())',
      [randomUUID(), org, id, role],
    );
    users.set(org === orgId ? role : `other ${role}`, id);
    return id;
  };
  /** Signs a person in. `active` is the organization their session names. */
  const as = (name: string, active = orgId) => {
    signedIn.session = {
      user: {
        id: users.get(name)!,
        name,
        email: `${users.get(name)}@portal-test.example`,
        emailVerified: true,
      },
      session: { activeOrganizationId: active },
    };
  };
  const file = async (query = '') => {
    const { GET } = await import('@/app/(app)/billing/activity/export/route');
    const response = await GET(new Request(`http://localhost:3300/billing/activity/export${query}`));
    return { status: response.status, text: await response.text() };
  };
  /** Everything a refused step could have written for the organization. */
  const stored = async () =>
    (
      await pool.query(
        `select (select count(*)::int from core.billing_audit_log where org_id = $1) as log,
                (select count(*)::int from core.billing_accounts where org_id = $1) as accounts,
                (select count(*)::int from core.billing_subscriptions where org_id = $1) as plans`,
        [orgId],
      )
    ).rows[0] as Record<string, number>;

  beforeAll(async () => {
    for (const [id, name] of [
      [orgId, 'Gates'],
      [otherId, 'Gates other'],
    ])
      await pool.query('insert into core.organization(id,name,slug,created_at) values ($1,$2,$3,now())', [
        id,
        name,
        `portal-gates-${id!.slice(0, 8)}`,
      ]);
    for (const role of ['owner', ...NO_ACCESS]) await person(orgId, role);
    await person(otherId, 'owner');
    for (const [id, summary] of [
      [orgId, 'Our plan changed'],
      [otherId, 'Their plan changed'],
    ])
      await pool.query(
        "insert into core.billing_audit_log(org_id,actor_label,action,summary) values ($1,'Gate owner','plan.changed',$2)",
        [id, summary],
      );
  }, 60_000);

  afterAll(async () => {
    await pool.query('delete from core.organization where id = any($1)', [[orgId, otherId]]);
    await pool.query('delete from core."user" where id = any($1)', [[...users.values()]]);
    await pool.end();
  });

  it('DYN-18 DYN-23 the billing activity holds the rows of the active organization only', async () => {
    as('owner');
    const mine = await file();
    expect(mine.status).toBe(200);
    expect(mine.text).toContain('Our plan changed');
    expect(mine.text).not.toContain('Their plan changed');
    expect((await file('?show=payments')).text).not.toContain('Our plan changed');

    as('other owner', otherId);
    const theirs = await file();
    expect(theirs.text).toContain('Their plan changed');
    expect(theirs.text).not.toContain('Our plan changed');

    // A session that names an organization the person is not in never reads that organization.
    as('other owner', orgId);
    expect((await file()).text).not.toContain('Our plan changed');
  }, 60_000);

  it.each(NO_ACCESS)(
    'DYN-18 DYN-23 no right to see billing (%s): 404 and no rows',
    async (role) => {
      as(role);
      expect(await file()).toEqual({ status: 404, text: 'Not found.' });
    },
    60_000,
  );

  it('DYN-23 the file is refused without a session', async () => {
    signedIn.session = null;
    expect(await file()).toEqual({ status: 404, text: 'Not found.' });
  }, 60_000);

  it('DYN-21 plan and billing steps are refused without the right to manage billing', async () => {
    const actions = await import('@/server/billing-actions');
    const org = orgId as RenderedOrgId;
    const before = await stored();
    for (const role of ['member', 'viewer'] as const) {
      as(role);
      const refused = { ok: false, error: { code: 'forbidden' } };
      expect(await actions.updateBillingDetailsAction(org, DETAILS)).toMatchObject(refused);
      expect(await actions.cancelPlanAction(org, { reason: null, detail: null })).toMatchObject(refused);
      expect(await actions.pausePlanAction(org, { months: 1, reason: null })).toMatchObject(refused);
      expect(await actions.addBillingManagerAction(org, { userId: users.get('viewer')! })).toMatchObject(
        refused,
      );
    }
    expect(await stored()).toEqual(before);
  }, 60_000);

  it('DYN-21 a plan that was never started cannot be paused, canceled or kept', async () => {
    const actions = await import('@/server/billing-actions');
    const org = orgId as RenderedOrgId;
    as('owner');
    const before = await stored();
    for (const answer of [
      await actions.cancelPlanAction(org, { reason: null, detail: null }),
      await actions.pausePlanAction(org, { months: 1, reason: null }),
      await actions.keepPlanAction(org),
      await actions.undoPauseAction(org),
    ]) {
      expect(answer.ok).toBe(false);
      if (!answer.ok) expect(['forbidden', 'gateway_error', 'org_changed']).not.toContain(answer.error.code);
    }
    expect(await stored()).toEqual(before);
  }, 60_000);
});
