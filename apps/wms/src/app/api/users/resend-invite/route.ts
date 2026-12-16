/**
 * `POST /api/users/resend-invite` `{ email }`: Resend invite, from the Add user refusal for an
 * address with an open invite to the organization (F-46). Issues that invite again with a fresh
 * expiry and emails it through the shared invite sender. POST keeps the address out of URLs.
 * The same check as sending: a billing invite only by an owner (403), and it counts toward the
 * organization's daily invite cap (429). The person who resends it becomes the inviter.
 */
import { z } from 'zod';
import { defineRoute } from '@/server/api/define-route';
import { orgInviteDoor } from '@/server/auth/auth';
import { resendPendingOrgInvite } from '@/server/repositories/users-org-invite';

export const POST = defineRoute({
  permission: 'settings.users.create',
  body: z.object({ email: z.string().trim().min(3).max(254) }),
  // A resend is an email to someone else's mailbox: a few per window, like a password reset.
  rateLimit: { name: 'org-invite-resend', limit: 5, windowMs: 15 * 60_000 },
  transaction: false,
  handler: async ({ db, auth, body, audit }) => {
    const result = await resendPendingOrgInvite(db, body.email, {
      door: orgInviteDoor,
      actorUserId: auth.user.id,
      sessionId: auth.user.sessionId,
    });
    await audit({
      action: 'user.org_invite_resent',
      entity: 'user',
      entityId: result.email,
      detail: { email: result.email, expiresAt: result.expiresAt.toISOString() },
    });
    return { email: result.email, expiresAt: result.expiresAt.toISOString() };
  },
});
