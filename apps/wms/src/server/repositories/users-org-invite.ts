/**
 * Resend invite, from the Add user refusal (F-46 follow-up to KS-09). An address whose owner has
 * an open invite to the organization cannot be added until they accept it. The admin can send
 * that invite again from the message: the open invite is issued again with a fresh 7 day expiry,
 * the same role, team and inviter, and the email goes out through the shared invite sender (the
 * same email and link as the Portal and the CRM).
 *
 * A new invitation id, as the CRM's Resend does: the shared sender sends each invitation id once,
 * so mailing the same id again would be skipped as already sent.
 */
import { and, desc, eq, sql } from 'drizzle-orm';
import { invitation, organization, user } from '@kitstak/db/schema';
import type { InviteDoor } from '@kitstak/billing/server';
import type { AppDb } from '@/server/api/db';
import { AppError } from '@/server/api/errors';
import { warehouseOrgId } from '@/server/auth/credentials';
import { withWriteTx } from '@/server/db/sql';

/** The same lifetime as an invite from the Portal or the CRM. */
const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export const NO_OPEN_INVITE_MESSAGE =
  'There is no open invite for this email any more. They may have accepted it, or it was canceled.';

export interface ResentOrgInvite {
  readonly email: string;
  readonly expiresAt: Date;
}

export async function resendPendingOrgInvite(
  db: AppDb,
  rawEmail: string,
  deps: { readonly send: InviteDoor['send']; readonly now?: Date },
): Promise<ResentOrgInvite> {
  const email = rawEmail.trim().toLowerCase();
  const now = deps.now ?? new Date();
  const fresh = await withWriteTx(db, async (tx) => {
    const orgId = await warehouseOrgId(tx, now);
    const open = await tx
      .select()
      .from(invitation)
      .where(
        and(
          eq(invitation.organizationId, orgId),
          sql`lower(${invitation.email}) = ${email}`,
          eq(invitation.status, 'pending'),
        ),
      )
      .orderBy(desc(invitation.createdAt));
    const latest = open[0];
    if (!latest) throw new AppError('NOT_FOUND', NO_OPEN_INVITE_MESSAGE);
    await tx
      .update(invitation)
      .set({ status: 'canceled' })
      .where(
        and(
          eq(invitation.organizationId, orgId),
          sql`lower(${invitation.email}) = ${email}`,
          eq(invitation.status, 'pending'),
        ),
      );
    const [row] = await tx
      .insert(invitation)
      .values({
        organizationId: orgId,
        email,
        role: latest.role,
        teamId: latest.teamId,
        status: 'pending',
        expiresAt: new Date(now.getTime() + INVITE_TTL_MS),
        createdAt: now,
        inviterId: latest.inviterId,
      })
      .returning();
    if (!row) throw new Error('Invitation insert returned no row');
    const [names] = await tx
      .select({ orgName: organization.name, inviterName: user.name })
      .from(organization)
      .leftJoin(user, eq(user.id, row.inviterId))
      .where(eq(organization.id, orgId))
      .limit(1);
    return {
      row,
      orgName: names?.orgName ?? 'your team',
      inviterName: names?.inviterName?.trim() || 'A teammate',
    };
  });
  // After the commit, so the link never points at an invite that was rolled back. The shared
  // sender queues the email when the provider is down; it never turns the resend into an error.
  await deps.send({
    invitationId: fresh.row.id,
    orgId: fresh.row.organizationId,
    orgName: fresh.orgName,
    email: fresh.row.email,
    inviterName: fresh.inviterName,
    expiresAt: fresh.row.expiresAt,
  });
  return { email: fresh.row.email, expiresAt: fresh.row.expiresAt };
}
