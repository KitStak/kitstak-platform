/**
 * The warehouse only role: floor staff who sign in to the WMS and Crew only, and use no seat
 * (`CATALOG.freeRoles`). The pure rules run everywhere. The seat checks at the shared Better Auth
 * doors run against the local dev Postgres (docs/billing/DEV.md) and are skipped without it.
 */
import { afterAll, describe, expect, it, vi } from 'vitest';
import { CATALOG, type PlanSelection } from '../catalog';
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
import { billingAccessFor } from './access';
import { billingOrganizationOptions } from './auth-hooks';
import { createCheckout } from './checkout';
import { hasBillingRole, isFreeRole, isWarehouseOnlyRole, usesSeat, WAREHOUSE_ONLY_ROLE } from './roles';
import { checkSeatAvailable, countBillableSeats } from './usage';

const { pool, db, available } = await openTestDb();
vi.setConfig({ testTimeout: 60_000 });

const CRM = (seats: number): PlanSelection => ({
  products: ['crm'],
  seats,
  warehouses: 1,
  people: 1,
  interval: 'monthly',
});
const orgs: TestOrg[] = [];

afterAll(async () => {
  for (const org of orgs) await removeTestOrg(pool, org);
  await pool.end();
});

describe('the warehouse only role (pure)', () => {
  it('is in the free roles of the catalog', () => {
    expect(WAREHOUSE_ONLY_ROLE).toBe('warehouse');
    expect(CATALOG.freeRoles as readonly string[]).toContain(WAREHOUSE_ONLY_ROLE);
  });

  it('uses no seat alone or with billing, and a seat with any paid role', () => {
    expect(isFreeRole('warehouse')).toBe(true);
    expect(usesSeat('warehouse')).toBe(false);
    expect(usesSeat('warehouse,billing')).toBe(false);
    expect(usesSeat('warehouse,guest')).toBe(false);
    expect(usesSeat('member,warehouse')).toBe(true);
    expect(usesSeat('warehouse,viewer')).toBe(true);
    expect(usesSeat('deactivated:warehouse')).toBe(false);
  });

  it('gives no billing access unless the person also holds billing', () => {
    expect(billingAccessFor('warehouse', false, 'Maya Chen')).toMatchObject({
      canView: false,
      canManage: false,
      isBillingManager: false,
    });
    expect(billingAccessFor('warehouse,billing', false, 'Maya Chen')).toMatchObject({
      canView: true,
      canManage: true,
      isBillingManager: true,
      isOwner: false,
    });
    expect(hasBillingRole('warehouse')).toBe(false);
    expect(isWarehouseOnlyRole('warehouse,billing')).toBe(true);
    expect(isWarehouseOnlyRole('member,warehouse')).toBe(false);
  });
});

describe.skipIf(!available)('warehouse only people and the seat limit (database)', () => {
  it('invite and change to warehouse need no seat; warehouse to member needs one', async () => {
    const org = await createTestOrg(pool);
    orgs.push(org);
    const rt = testRuntime(db);
    const actor = { userId: org.owner.id, label: org.owner.name };
    const member = await addPerson(pool, org.orgId, 'member', 'Sam Rivera');
    const floor = await addPerson(pool, org.orgId, 'warehouse', 'Ana Floor');
    // A plan with 2 seats: the owner and one member. It is full. The warehouse person is not counted.
    const checkout = await createCheckout(rt, {
      orgId: org.orgId,
      orgName: org.name,
      selection: CRM(2),
      actor,
      actorEmail: org.owner.email,
    });
    if (!checkout.ok) throw new Error(checkout.error.message);
    const paid = await completeTestCheckout(rt, {
      sessionId: checkout.data.sessionId,
      cardNumber: '4242 4242 4242 4242',
      expMonth: 12,
      expYear: 2031,
      cvc: '123',
      name: 'Maya Chen',
      postalCode: '60601',
    });
    if (!paid.ok) throw new Error(paid.error.message);
    expect(await countBillableSeats(db, org.orgId)).toEqual({ used: 2, pendingInvites: 0 });
    expect((await checkSeatAvailable(db, { orgId: org.orgId, adding: 1, role: 'member' })).ok).toBe(false);
    expect((await checkSeatAvailable(db, { orgId: org.orgId, adding: 1, role: 'warehouse' })).ok).toBe(true);

    const hooks = billingOrganizationOptions({
      db,
      portalUrl: TEST_PORTAL_URL,
      allowAll: () => false,
    }).organizationHooks!;
    const organization = { id: org.orgId, name: org.name, slug: 'x', createdAt: new Date() };
    const inviter = { id: org.owner.id, email: org.owner.email, name: org.owner.name } as never;
    const invite = (email: string, role: string) =>
      hooks.beforeCreateInvitation!({
        invitation: { email, role, organizationId: org.orgId, inviterId: org.owner.id },
        inviter,
        organization,
      } as never);
    const changeRole = (current: string, newRole: string) =>
      hooks.beforeUpdateMemberRole!({
        member: { id: 'm', role: current, organizationId: org.orgId, userId: floor.id },
        newRole,
        user: {},
        organization,
      } as never);

    // Inviting with the warehouse role goes through a full plan; a member invite does not.
    await expect(invite('picker@kitstak-test.example', 'warehouse')).resolves.toBeUndefined();
    await expect(invite('another@kitstak-test.example', 'member')).rejects.toMatchObject({
      body: { code: 'SEAT_LIMIT_REACHED' },
    });
    // An open warehouse invite holds no seat either.
    await pool.query(
      `insert into core.invitation (organization_id, email, role, status, expires_at, inviter_id) values ($1, $2, 'warehouse', 'pending', now() + interval '7 days', $3)`,
      [org.orgId, 'picker@kitstak-test.example', org.owner.id],
    );
    expect(await countBillableSeats(db, org.orgId)).toEqual({ used: 2, pendingInvites: 0 });

    // A member moved to warehouse frees a seat and needs none; warehouse to member needs one.
    await expect(changeRole('member', 'warehouse')).resolves.toBeUndefined();
    await expect(changeRole('viewer', 'warehouse,billing')).resolves.toBeUndefined();
    await expect(changeRole('warehouse', 'member')).rejects.toMatchObject({
      body: { code: 'SEAT_LIMIT_REACHED' },
    });
    await expect(changeRole('warehouse,billing', 'viewer')).rejects.toMatchObject({
      body: { code: 'SEAT_LIMIT_REACHED' },
    });

    // Once the member is moved to warehouse there is room, and warehouse to member goes through.
    await pool.query(
      `update core.member set role = 'warehouse' where organization_id = $1 and user_id = $2`,
      [org.orgId, member.id],
    );
    expect(await countBillableSeats(db, org.orgId)).toEqual({ used: 1, pendingInvites: 0 });
    await expect(changeRole('warehouse', 'member')).resolves.toBeUndefined();

    await pool.query(`delete from core."user" where id = any($1::uuid[])`, [[member.id, floor.id]]);
  });
});
