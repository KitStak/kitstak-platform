/**
 * F-46 follow-up to KS-09: when Add user is refused because the person has an open invite to the
 * organization, the admin can resend that invite from the message. The invite is issued again
 * with a fresh expiry (a new id, so the shared invite mailer does not treat it as already sent),
 * and the email goes out through the same shared sender as the Portal and the CRM.
 */
import { and, eq } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { invitation, member, organization } from '@kitstak/db/schema';
import type { AppDb } from '@/server/api/db';
import { seededDb, type SeededDb } from '../foundation-f3/fixtures';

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
    current = await seededDb();
    const { orgId, row: old } = await openInvite('billing@team.example', new Date(NOW.getTime() + DAY));
    const send = vi.fn(async () => {});
    const result = await resendPendingOrgInvite(current.db, ' Billing@Team.example ', {
      send,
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
    current = await seededDb();
    await openInvite('late@team.example', new Date(NOW.getTime() - DAY));
    const send = vi.fn(async () => {});
    const result = await resendPendingOrgInvite(current.db, 'late@team.example', {
      send,
      actorUserId: current.ids.admin,
      now: NOW,
    });
    expect(result.expiresAt).toEqual(new Date(NOW.getTime() + 7 * DAY));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('says so when there is no open invite to resend, and sends nothing', async () => {
    current = await seededDb();
    const send = vi.fn(async () => {});
    await expect(
      resendPendingOrgInvite(current.db, 'nobody@team.example', {
        send,
        actorUserId: current.ids.admin,
        now: NOW,
      }),
    ).rejects.toThrow(NO_OPEN_INVITE_MESSAGE);
    expect(send).not.toHaveBeenCalled();
  });
});
