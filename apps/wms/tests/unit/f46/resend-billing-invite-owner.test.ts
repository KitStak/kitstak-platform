/**
 * F-46: only an owner may send a billing invite (the shared rule in @kitstak/billing), so only an
 * owner may send one again. Resend invite in the Add user refusal used to skip that rule: any
 * admin could mail a fresh billing invite. Now a non-owner gets a 403 with a plain reason, and the
 * refusal they read in Add user offers no Resend button for a billing invite.
 */
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { invitation, member, user } from '@kitstak/db/schema';
import type { AppDb } from '@/server/api/db';
import { AppError } from '@/server/api/errors';
import { users } from '@/server/db/schema';
import { PENDING_BILLING_INVITE_MESSAGE, PENDING_INVITE_MESSAGE } from '@/lib/grid-defs/admin/users';
import { showsResendInvite } from '@/components/admin/users/resend-invite-button';
import { assignRole, type SeededDb } from '../foundation-f3/fixtures';
import { seededWithBilling, testInviteDoor } from './test-invite-door';

let current: SeededDb;
vi.mock('@/server/api/db', () => {
  const get = async (): Promise<AppDb> => current.db;
  return { getAppDb: get, getPlatformDb: get, getTenantDbFor: get };
});

const { buildAuthContext } = await import('@/server/auth/context');
const { warehouseOrgId } = await import('@/server/auth/credentials');
const { BILLING_INVITE_OWNER_ONLY_MESSAGE, resendPendingOrgInvite } =
  await import('@/server/repositories/users-org-invite');
const { createUser } = await import('@/server/repositories/users');

const NOW = new Date('2026-12-08T12:00:00Z');
const DAY = 86_400_000;
const PASSWORD = 'Typed-By-Admin-2026!x';

async function makeOwner(userId: string): Promise<void> {
  const orgId = await warehouseOrgId(current.db);
  await current.db
    .update(member)
    .set({ role: 'owner' })
    .where(and(eq(member.organizationId, orgId), eq(member.userId, userId)));
}

async function openInvite(email: string, role: string, expiresAt = new Date(NOW.getTime() + DAY)) {
  const orgId = await warehouseOrgId(current.db);
  const [row] = await current.db
    .insert(invitation)
    .values({
      organizationId: orgId,
      email,
      role,
      status: 'pending',
      expiresAt,
      inviterId: current.ids.admin,
    })
    .returning();
  if (!row) throw new Error('missing invite');
  return { orgId, row };
}

describe('Resend invite follows the owner only rule for billing invites', () => {
  afterEach(async () => {
    await current.close();
  });

  it('refuses a non-owner with a 403 and a clear reason, and changes nothing', async () => {
    current = await seededWithBilling();
    const { orgId, row } = await openInvite('billing@team.example', 'billing');
    const send = vi.fn(async () => {});
    const refused = await resendPendingOrgInvite(current.db, 'billing@team.example', {
      door: testInviteDoor(send),
      actorUserId: current.ids.admin,
      now: NOW,
    }).catch((error: unknown) => error);

    expect(refused).toBeInstanceOf(AppError);
    expect((refused as AppError).status).toBe(403);
    expect((refused as AppError).message).toBe(BILLING_INVITE_OWNER_ONLY_MESSAGE);
    expect(send).not.toHaveBeenCalled();
    const rows = await current.db.select().from(invitation).where(eq(invitation.organizationId, orgId));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: row.id, status: 'pending' });
  });

  it('also refuses a role that names billing next to another role', async () => {
    current = await seededWithBilling();
    await openInvite('both@team.example', 'member,billing');
    const send = vi.fn(async () => {});
    await expect(
      resendPendingOrgInvite(current.db, 'both@team.example', {
        door: testInviteDoor(send),
        actorUserId: current.ids.admin,
        now: NOW,
      }),
    ).rejects.toThrow(BILLING_INVITE_OWNER_ONLY_MESSAGE);
    expect(send).not.toHaveBeenCalled();
  });

  it('lets an owner resend a billing invite', async () => {
    current = await seededWithBilling();
    await makeOwner(current.ids.admin);
    await openInvite('billing@team.example', 'billing');
    const send = vi.fn(async () => {});
    const result = await resendPendingOrgInvite(current.db, 'billing@team.example', {
      door: testInviteDoor(send),
      actorUserId: current.ids.admin,
      now: NOW,
    });
    expect(result.expiresAt).toEqual(new Date(NOW.getTime() + 7 * DAY));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('lets a non-owner resend an invite without the billing role', async () => {
    current = await seededWithBilling();
    await openInvite('member@team.example', 'member');
    const send = vi.fn(async () => {});
    await resendPendingOrgInvite(current.db, 'member@team.example', {
      door: testInviteDoor(send),
      actorUserId: current.ids.admin,
      now: NOW,
    });
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe('Add user offers Resend for a billing invite to owners only', () => {
  afterEach(async () => {
    await current.close();
  });

  async function adminAuth() {
    const [row] = await current.db.select().from(users).where(eq(users.id, current.ids.admin)).limit(1);
    if (!row) throw new Error('missing admin fixture');
    return await buildAuthContext(current.db, {
      id: row.id,
      email: row.email,
      name: row.name,
      role: row.role,
      userType: row.userType,
      allClients: row.allClients,
      isApiUser: row.isApiUser,
      sessionId: 's-test',
      sessionVersion: row.sessionVersion,
      sessionExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      orgId: '00000000-0000-4000-8000-000000000000',
      orgName: 'KitStak',
      orgSlug: 'kitstak',
      tenantSchema: 'wms',
    });
  }

  async function addBillingInvitee(email: string): Promise<string> {
    await assignRole(current, current.ids.viewer, 'f46-o', []);
    await current.db.insert(user).values({ id: randomUUID(), name: 'Bill Payer', email });
    await openInvite(email, 'billing', new Date(Date.now() + 7 * DAY));
    const refused = await createUser(
      current.db,
      await adminAuth(),
      { userId: current.ids.admin, source: 'test' },
      {
        firstName: 'Bill',
        lastName: 'Payer',
        email,
        userType: 'Operation',
        sendWelcomeEmail: false,
        isActive: true,
        password: PASSWORD,
        confirmPassword: PASSWORD,
        roleIds: ['role-f46-o'],
        warehouseIds: [current.ids.wh1],
        allClients: true,
        clientIds: [],
      },
    ).catch((error: unknown) => error);
    if (!(refused instanceof Error)) throw new Error('Add user was not refused');
    return refused.message;
  }

  it('a non-owner reads that only an owner can resend it, with no Resend button', async () => {
    current = await seededWithBilling();
    const message = await addBillingInvitee('billing@team.example');
    expect(message).toContain(PENDING_BILLING_INVITE_MESSAGE);
    expect(showsResendInvite(PENDING_BILLING_INVITE_MESSAGE)).toBe(false);
  });

  it('an owner gets the usual refusal, with the Resend button', async () => {
    current = await seededWithBilling();
    await makeOwner(current.ids.admin);
    const message = await addBillingInvitee('billing@team.example');
    expect(message).toContain(PENDING_INVITE_MESSAGE);
    expect(showsResendInvite(PENDING_INVITE_MESSAGE)).toBe(true);
  });
});
