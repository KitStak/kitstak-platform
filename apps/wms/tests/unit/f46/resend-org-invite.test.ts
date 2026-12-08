/**
 * F-46 follow-up to KS-09: when Add user is refused because the person has an open invite to the
 * organization, the admin can resend that invite from the message. The invite is issued again
 * with a fresh expiry (a new id, so the shared invite mailer does not treat it as already sent),
 * and the email goes out through the same shared sender as the Portal and the CRM.
 */
import { and, eq } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { invitation, member, organization, rateLimit } from '@kitstak/db/schema';
import { INVITES_PER_DAY } from '@kitstak/billing/server';
import type { AppDb } from '@/server/api/db';
import { AppError } from '@/server/api/errors';
import type { SeededDb } from '../foundation-f3/fixtures';
import { seededWithBilling, testInviteDoor } from './test-invite-door';

let current: SeededDb;
vi.mock('@/server/api/db', () => {
  const get = async (): Promise<AppDb> => current.db;
  return { getAppDb: get, getPlatformDb: get, getTenantDbFor: get };
});

const { warehouseOrgId } = await import('@/server/auth/credentials');
const { NO_OPEN_INVITE_MESSAGE, resendPendingOrgInvite } =
  await import('@/server/repositories/users-org-invite');

const NOW = new Date('2026-12-08T12:00:00Z');
const DAY = 86_400_000;

async function openInvite(email: string, expiresAt: Date) {
  const orgId = await warehouseOrgId(current.db);
  // Only an owner may resend a billing invite (resend-billing-invite-owner.test.ts).
  await current.db
    .update(member)
    .set({ role: 'owner' })
    .where(and(eq(member.organizationId, orgId), eq(member.userId, current.ids.admin)));
  const [row] = await current.db
    .insert(invitation)
    .values({
      organizationId: orgId,
      email,
      role: 'billing',
      status: 'pending',
      expiresAt,
      inviterId: current.ids.admin,
    })
    .returning();
  if (!row) throw new Error('missing invite');
  return { orgId, row };
}

describe('resend an open organization invite from Add user', () => {
  afterEach(async () => {
    await current.close();
  });

  it('issues the invite again with a fresh 7 day expiry and emails it', async () => {
    current = await seededWithBilling();
    const { orgId, row: old } = await openInvite('billing@team.example', new Date(NOW.getTime() + DAY));
    const send = vi.fn(async () => {});
    const result = await resendPendingOrgInvite(current.db, ' Billing@Team.example ', {
      door: testInviteDoor(send),
      actorUserId: current.ids.admin,
      now: NOW,
    });

    expect(result.email).toBe('billing@team.example');
    expect(result.expiresAt).toEqual(new Date(NOW.getTime() + 7 * DAY));
    const rows = await current.db.select().from(invitation).where(eq(invitation.organizationId, orgId));
    expect(rows.find((entry) => entry.id === old.id)?.status).toBe('canceled');
    const fresh = rows.filter((entry) => entry.status === 'pending');
    expect(fresh).toHaveLength(1);
    expect(fresh[0]).toMatchObject({
      email: 'billing@team.example',
      role: 'billing',
      inviterId: current.ids.admin,
      expiresAt: new Date(NOW.getTime() + 7 * DAY),
    });
    const [org] = await current.db.select().from(organization).where(eq(organization.id, orgId));
    expect(send).toHaveBeenCalledWith({
      invitationId: fresh[0]?.id,
      orgId,
      orgName: org?.name,
      email: 'billing@team.example',
      inviterName: expect.any(String),
      expiresAt: new Date(NOW.getTime() + 7 * DAY),
    });
  });

  it('also refreshes an open invite that ran out meanwhile', async () => {
    current = await seededWithBilling();
    await openInvite('late@team.example', new Date(NOW.getTime() - DAY));
    const send = vi.fn(async () => {});
    const result = await resendPendingOrgInvite(current.db, 'late@team.example', {
      door: testInviteDoor(send),
      actorUserId: current.ids.admin,
      now: NOW,
    });
    expect(result.expiresAt).toEqual(new Date(NOW.getTime() + 7 * DAY));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('says so when there is no open invite to resend, and sends nothing', async () => {
    current = await seededWithBilling();
    const send = vi.fn(async () => {});
    await expect(
      resendPendingOrgInvite(current.db, 'nobody@team.example', {
        door: testInviteDoor(send),
        actorUserId: current.ids.admin,
        now: NOW,
      }),
    ).rejects.toThrow(NO_OPEN_INVITE_MESSAGE);
    expect(send).not.toHaveBeenCalled();
  });
});

describe('a resend is a new invite from the person who pressed Resend', () => {
  afterEach(async () => {
    await current.close();
  });

  it('names the person who resent it as the inviter, as the Portal and the CRM do', async () => {
    current = await seededWithBilling();
    const orgId = await warehouseOrgId(current.db);
    // Sent first by the operator, resent by the admin.
    await current.db
      .insert(invitation)
      .values({
        organizationId: orgId,
        email: 'pat@team.example',
        role: 'member',
        status: 'pending',
        expiresAt: new Date(NOW.getTime() + DAY),
        inviterId: current.ids.operator,
      });
    const send = vi.fn(async () => {});
    await resendPendingOrgInvite(current.db, 'pat@team.example', {
      door: testInviteDoor(send),
      actorUserId: current.ids.admin,
      now: NOW,
    });

    const [fresh] = await current.db
      .select()
      .from(invitation)
      .where(and(eq(invitation.organizationId, orgId), eq(invitation.status, 'pending')));
    expect(fresh?.inviterId).toBe(current.ids.admin);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ inviterName: 'Admin' }));
  });

  it("counts toward the organization's daily invite cap", async () => {
    current = await seededWithBilling();
    const orgId = await warehouseOrgId(current.db);
    await current.db
      .insert(invitation)
      .values({
        organizationId: orgId,
        email: 'pat@team.example',
        role: 'member',
        status: 'pending',
        expiresAt: new Date(NOW.getTime() + DAY),
        inviterId: current.ids.admin,
      });
    const send = vi.fn(async () => {});
    await resendPendingOrgInvite(current.db, 'pat@team.example', {
      door: testInviteDoor(send),
      actorUserId: current.ids.admin,
      now: NOW,
    });
    const [counter] = await current.db
      .select()
      .from(rateLimit)
      .where(eq(rateLimit.key, `billing:invite-day:${orgId}`));
    expect(counter?.count).toBe(1);
  });

  it("is refused with a 429 once the day's invites are used up, and changes nothing", async () => {
    current = await seededWithBilling();
    const orgId = await warehouseOrgId(current.db);
    const { row } = await openInvite('full@team.example', new Date(NOW.getTime() + DAY));
    await current.db
      .insert(rateLimit)
      .values({
        key: `billing:invite-day:${orgId}`,
        count: INVITES_PER_DAY.withoutPlan,
        lastRequest: Date.now(),
      });
    const send = vi.fn(async () => {});
    const refused = await resendPendingOrgInvite(current.db, 'full@team.example', {
      door: testInviteDoor(send),
      actorUserId: current.ids.admin,
      now: NOW,
    }).catch((error: unknown) => error);

    expect(refused).toBeInstanceOf(AppError);
    expect((refused as AppError).status).toBe(429);
    expect((refused as AppError).message).toContain('invites today');
    expect(send).not.toHaveBeenCalled();
    const rows = await current.db.select().from(invitation).where(eq(invitation.organizationId, orgId));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: row.id, status: 'pending' });
  });
});
