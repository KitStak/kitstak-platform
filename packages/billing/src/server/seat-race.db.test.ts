/**
 * Two requests for the last seat of a plan (DB-05). Whatever the order, one gets it and the other is
 * refused. Runs against the local dev Postgres (docs/billing/DEV.md) and is skipped without it.
 */
import { createHmac, randomUUID } from 'node:crypto';
import { createAuth } from '@kitstak/auth';
import * as schema from '@kitstak/db/schema';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { completeTestCheckout } from '../gateway/test';
import {
  addPerson,
  createTestOrg,
  openTestDb,
  removeTestOrg,
  testRuntime,
  TEST_PORTAL_URL,
  type TestOrg,
} from '../testing/db';
import { billingOrganizationOptions, inviteDoor } from './auth-hooks';
import { createCheckout } from './checkout';
import type { BillingDb } from './db';
import { countBillableSeats } from './usage';

const { pool, db, available } = await openTestDb();
vi.setConfig({ testTimeout: 60_000 });
const orgs: TestOrg[] = [];

afterAll(async () => {
  for (const org of orgs) await removeTestOrg(pool, org);
  await pool.end();
});

const settings = { db, portalUrl: TEST_PORTAL_URL, allowAll: () => false };

/** An organization whose owner holds one of two paid seats. */
async function oneSeatLeft(extraRoles: readonly string[] = []): Promise<TestOrg> {
  const org = await createTestOrg(pool, extraRoles);
  orgs.push(org);
  const rt = testRuntime(db);
  const checkout = await createCheckout(rt, {
    orgId: org.orgId,
    orgName: org.name,
    actorEmail: org.owner.email,
    actor: { userId: org.owner.id, label: org.owner.name },
    selection: { products: ['crm'], seats: 2, warehouses: 1, people: 1, interval: 'monthly' },
  });
  if (!checkout.ok) throw new Error(checkout.error.message);
  const paid = await completeTestCheckout(rt, {
    sessionId: checkout.data.sessionId,
    cardNumber: '4242424242424242',
    expMonth: 12,
    expYear: 2032,
    cvc: '123',
    name: 'Maya Chen',
    postalCode: '60601',
  });
  if (!paid.ok) throw new Error(paid.error.message);
  return org;
}

const seatsTaken = async (orgId: string): Promise<number> => {
  const { used, pendingInvites } = await countBillableSeats(db, orgId);
  return used + pendingInvites;
};

const invitesOf = async (orgId: string): Promise<string[]> =>
  (
    await pool.query<{ status: string }>(
      'select status from core.invitation where organization_id = $1 order by status',
      [orgId],
    )
  ).rows.map((row) => row.status);

async function writeInvite(on: Pick<typeof pool, 'query'>, org: TestOrg, email: string): Promise<string> {
  const { rows } = await on.query<{ id: string }>(
    `insert into core.invitation (organization_id, email, role, status, expires_at, inviter_id)
     values ($1, $2, 'member', 'pending', now() + interval '7 days', $3) returning id`,
    [org.orgId, email, org.owner.id],
  );
  return rows[0]!.id;
}

describe.skipIf(!available)('two requests for the last seat (DB-05)', () => {
  it('keeps one of two invites that both found the last seat free, and mails only that one', async () => {
    const org = await oneSeatLeft();
    const shared = billingOrganizationOptions(settings);
    const hooks = shared.organizationHooks!;
    const organization = { id: org.orgId, name: org.name };
    const emails = [`a-${randomUUID()}@kitstak-test.example`, `b-${randomUUID()}@kitstak-test.example`];
    const invitation = (email: string) => ({
      email,
      role: 'member',
      organizationId: org.orgId,
      inviterId: org.owner.id,
    });
    for (const email of emails)
      await hooks.beforeCreateInvitation!({
        invitation: invitation(email),
        inviter: { id: org.owner.id },
        organization,
      } as never);
    const ids: string[] = [];
    for (const email of emails) ids.push(await writeInvite(pool, org, email));
    const finish = async (index: number) => {
      const row = { ...invitation(emails[index]!), id: ids[index]!, expiresAt: new Date() };
      await shared.sendInvitationEmail!(
        {
          id: row.id,
          role: row.role,
          email: row.email,
          organization,
          inviter: { user: { name: org.owner.name } },
          invitation: row,
        } as never,
        undefined,
      );
      await hooks.afterCreateInvitation!({ invitation: row, organization } as never);
    };
    const results = await Promise.allSettled([finish(0), finish(1)]);
    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(results.find((result) => result.status === 'rejected')).toMatchObject({
      reason: { body: { code: 'SEAT_LIMIT_REACHED' } },
    });
    expect(await invitesOf(org.orgId)).toEqual(['canceled', 'pending']);
    expect(await seatsTaken(org.orgId)).toBe(2);
    const kept = ids[results.findIndex((result) => result.status === 'fulfilled')]!;
    const mails = await pool.query<{ dedupe_key: string }>(
      `select dedupe_key from core.billing_emails where org_id = $1 and template = 'invitation'`,
      [org.orgId],
    );
    expect(mails.rows).toEqual([{ dedupe_key: `invite:${kept}` }]);
  });

  it('keeps an older invite that is sent again after the plan was made smaller', async () => {
    const org = await oneSeatLeft();
    const email = `${randomUUID()}@kitstak-test.example`;
    const id = await writeInvite(pool, org, email);
    await pool.query(`update core.invitation set created_at = now() - interval '1 day' where id = $1`, [id]);
    await pool.query('update core.billing_subscriptions set seats = 1 where org_id = $1', [org.orgId]);
    await billingOrganizationOptions(settings).sendInvitationEmail!(
      {
        id,
        role: 'member',
        email,
        organization: { id: org.orgId, name: org.name },
        inviter: { user: { name: org.owner.name } },
        invitation: { id, expiresAt: new Date() },
      } as never,
      undefined,
    );
    expect(await invitesOf(org.orgId)).toEqual(['pending']);
  });

  it('never goes past the plan when invites reach the shared endpoint together', async () => {
    const org = await oneSeatLeft();
    const secret = 'local-seat-race-' + randomUUID();
    const token = randomUUID();
    await pool.query(
      `insert into core.session (token, user_id, expires_at, created_at, updated_at, active_organization_id)
       values ($1, $2, now() + interval '1 day', now(), now(), $3)`,
      [token, org.owner.id, org.orgId],
    );
    const auth = createAuth({
      db: drizzle(pool, { schema }),
      schema,
      secret,
      baseURL: TEST_PORTAL_URL,
      trustedOrigins: [TEST_PORTAL_URL],
      organization: billingOrganizationOptions(settings),
    });
    const signature = createHmac('sha256', secret).update(token).digest('base64');
    const answers = await Promise.all(
      Array.from({ length: 6 }, () =>
        auth.handler(
          new Request(TEST_PORTAL_URL + '/api/auth/organization/invite-member', {
            method: 'POST',
            headers: {
              origin: TEST_PORTAL_URL,
              // Its own address, so other tests keep their share of the invite limit.
              'x-forwarded-for': `198.51.100.${1 + Math.floor(Math.random() * 250)}`,
              cookie: 'kitstak.session_token=' + encodeURIComponent(token + '.' + signature),
              'content-type': 'application/json',
            },
            body: JSON.stringify({
              organizationId: org.orgId,
              role: 'member',
              email: `${randomUUID()}@kitstak-test.example`,
            }),
          }),
        ),
      ),
    );
    const statuses = answers.map((answer) => answer.status).sort();
    expect(statuses).toEqual([200, 403, 403, 403, 403, 403]);
    expect(await seatsTaken(org.orgId)).toBe(2);
  });

  it('makes a second app wait until the first has written its invite', async () => {
    const org = await oneSeatLeft();
    const invite = (email: string, held?: Promise<void>, checked?: () => void) =>
      db.transaction(async (tx) => {
        await inviteDoor({ ...settings, db: tx as unknown as BillingDb }).check({
          orgId: org.orgId,
          inviterId: org.owner.id,
          email,
          role: 'member',
        });
        checked?.();
        await held;
        await tx.insert(schema.invitation).values({
          organizationId: org.orgId,
          email,
          role: 'member',
          status: 'pending',
          expiresAt: new Date(Date.now() + 86_400_000),
          inviterId: org.owner.id,
        });
      });
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    let first: Promise<void> | undefined;
    await new Promise<void>((resolve, reject) => {
      first = invite(`a-${randomUUID()}@kitstak-test.example`, held, resolve);
      first.catch(reject);
    });
    const second = invite(`b-${randomUUID()}@kitstak-test.example`);
    second.catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 300));
    release();
    await first;
    await expect(second).rejects.toMatchObject({ body: { code: 'SEAT_LIMIT_REACHED' } });
    expect(await seatsTaken(org.orgId)).toBe(2);
  });

  it('gives a guest their old role back when the last seat went to someone else', async () => {
    const org = await oneSeatLeft();
    const guest = await addPerson(pool, org.orgId, 'guest');
    const hooks = billingOrganizationOptions(settings).organizationHooks!;
    const organization = { id: org.orgId, name: org.name };
    const [row] = (
      await pool.query<{ id: string }>(
        'select id from core.member where organization_id = $1 and user_id = $2',
        [org.orgId, guest.id],
      )
    ).rows;
    await hooks.beforeUpdateMemberRole!({
      member: { id: row!.id, role: 'guest' },
      newRole: 'member',
      organization,
    } as never);
    await writeInvite(pool, org, `${randomUUID()}@kitstak-test.example`);
    await pool.query(`update core.member set role = 'member' where id = $1`, [row!.id]);
    await expect(
      hooks.afterUpdateMemberRole!({
        member: { id: row!.id, role: 'member' },
        previousRole: 'guest',
        organization,
      } as never),
    ).rejects.toMatchObject({ body: { code: 'SEAT_LIMIT_REACHED' } });
    const after = await pool.query('select role from core.member where id = $1', [row!.id]);
    expect(after.rows).toEqual([{ role: 'guest' }]);
    expect(await seatsTaken(org.orgId)).toBe(2);
  });
});
