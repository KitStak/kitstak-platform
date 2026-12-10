/**
 * Resend for a pending invite, in Organization settings and on the Billing team page (F-46). It
 * works as Resend does in the CRM and the WMS: the invite is issued again with a new id, the same
 * address, role and team, and a fresh 7 day expiry, and the old one is canceled.
 *
 * It goes through the invite endpoint itself, with no `resend` flag. So the person who resends
 * needs the same rights as to send it (only an owner for a billing invite), and the same shared
 * rules run (a verified inviter, a free seat, the day's count). Better Auth's `resend` flag kept the
 * old id, and the shared invite sender sends each id once, so no email went out.
 */
import { and, eq, ne } from 'drizzle-orm';
import { invitation } from '@kitstak/db/schema';
import type { Database } from '@/server/db';

export interface OpenInvite {
  readonly id: string;
  readonly email: string;
  readonly role: string | null;
  readonly teamId: string | null;
  readonly organizationId: string;
}

/** The invite endpoint's body that sends `open` again. PURE. */
export function resendInviteBody(open: OpenInvite): {
  email: string;
  role: string[];
  organizationId: string;
  teamId?: string;
} {
  const role = (open.role ?? 'member')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  return {
    email: open.email.trim().toLowerCase(),
    role: role.length > 0 ? role : ['member'],
    organizationId: open.organizationId,
    ...(open.teamId ? { teamId: open.teamId } : {}),
  };
}

/**
 * Cancels the invite that was sent again, when it is still open. The endpoint cancels an open
 * invite to the same address by itself, but not one that ran out, which would then stay on the
 * list next to the new one. Never touches the new invite.
 */
export async function retireResentInvite(
  db: Pick<Database, 'update'>,
  input: { readonly previousId: string; readonly organizationId: string; readonly freshId: string | null },
): Promise<void> {
  if (input.freshId === input.previousId) return;
  await db
    .update(invitation)
    .set({ status: 'canceled' })
    .where(
      and(
        eq(invitation.id, input.previousId),
        eq(invitation.organizationId, input.organizationId),
        eq(invitation.status, 'pending'),
        ...(input.freshId ? [ne(invitation.id, input.freshId)] : []),
      ),
    );
}
