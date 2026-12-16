/**
 * Resend invite, from the Add user refusal (F-46 follow-up to KS-09). An address whose owner has
 * an open invite to the organization cannot be added until they accept it. The admin can send
 * that invite again from the message: the open invite is issued again with a fresh 7 day expiry,
 * the same role and team, and the email goes out through the shared invite sender (the same email
 * and link as the Portal and the CRM). As there, the person who pressed Resend is the inviter.
 *
 * A new invitation id, as the CRM's Resend does: the shared sender sends each invitation id once,
 * so mailing the same id again would be skipped as already sent.
 *
 * A resend runs the shared invite door's own check (`InviteDoor.check` in @kitstak/billing), as the
 * CRM's and the Portal's do: only an owner may send a billing invite, the inviter's email must be
 * verified, the plan must have a seat, and it counts toward the organization's daily invite cap.
 */
import { APIError } from 'better-auth/api';
import { and, desc, eq, sql } from 'drizzle-orm';
import { invitation, organization, user } from '@kitstak/db/schema';
import { guardBillingRoleChange, type BillingDb, type InviteDoor } from '@kitstak/billing/server';
import type { AppDb } from '@/server/api/db';
import { AppError } from '@/server/api/errors';
import { warehouseOrgId } from '@/server/auth/credentials';
import { hasBillingTables } from '@/server/auth/plan';
import { withWriteTx } from '@/server/db/sql';

/** The same lifetime as an invite from the Portal or the CRM. */
const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export const NO_OPEN_INVITE_MESSAGE =
  'There is no open invite for this email any more. They may have accepted it, or it was canceled.';

/** A non-owner tried to resend a billing invite. */
export const BILLING_INVITE_OWNER_ONLY_MESSAGE =
  'Only an owner can resend a billing invite. Ask an owner of your organization to resend it.';

/** A refusal of the shared invite door, as this API's own error with the same sentence and code. */
function fromSharedDoor(error: unknown): unknown {
  if (!(error instanceof APIError)) return error;
  const body = (error.body ?? {}) as { code?: unknown; message?: unknown };
  const code = typeof body.code === 'string' ? body.code : undefined;
  if (code === 'BILLING_ROLE_OWNER_ONLY') return new AppError('FORBIDDEN', BILLING_INVITE_OWNER_ONLY_MESSAGE);
  const message =
    typeof body.message === 'string' && body.message.trim() !== ''
      ? body.message
      : 'This invite could not be sent.';
  const details = code ? { code } : undefined;
  return error.statusCode === 429
    ? new AppError('RATE_LIMITED', message, { details })
    : new AppError('FORBIDDEN', message, { details });
}

/**
 * Throws a 403 unless `actorUserId` may send an invite with this role: the rule of the send path
 * (`beforeCreateInvitation` in @kitstak/billing), which lets only an owner hand out the billing
 * role. Any other role passes untouched.
 */
export async function requireMayResendInvite(
  db: AppDb,
  input: { readonly orgId: string; readonly actorUserId: string | null; readonly role: string | null },
): Promise<void> {
  try {
    await guardBillingRoleChange(db as unknown as BillingDb, input.actorUserId, {
      door: 'invite',
      orgId: input.orgId,
      role: input.role ?? 'member',
    });
  } catch (error: unknown) {
    const code = error instanceof APIError ? (error.body as { code?: unknown } | undefined)?.code : undefined;
    if (code === 'BILLING_ROLE_OWNER_ONLY')
      throw new AppError('FORBIDDEN', BILLING_INVITE_OWNER_ONLY_MESSAGE);
    throw error;
  }
}

/** True when `actorUserId` may resend an invite with this role (see `requireMayResendInvite`). */
export async function mayResendInvite(
  db: AppDb,
  input: { readonly orgId: string; readonly actorUserId: string | null; readonly role: string | null },
): Promise<boolean> {
  try {
    await requireMayResendInvite(db, input);
    return true;
  } catch (error: unknown) {
    if (error instanceof AppError && error.code === 'FORBIDDEN') return false;
    throw error;
  }
}

export interface ResentOrgInvite {
  readonly email: string;
  readonly expiresAt: Date;
}

export async function resendPendingOrgInvite(
  db: AppDb,
  rawEmail: string,
  deps: {
    /** The shared invite door on a handle: `orgInviteDoor` in the app, a test door in tests. */
    readonly door: (db: AppDb) => InviteDoor;
    /** The person who pressed Resend. They become the inviter, as in the Portal and the CRM. */
    readonly actorUserId: string;
    readonly sessionId?: string;
    readonly now?: Date;
  },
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
    // The send path's own check, before anything is written, so a refusal leaves the open invite as
    // it was. Inside the transaction, as the CRM does, so a failed write counts nothing.
    // A local database with no billing tables (dev without DATABASE_URL) has no plan and no
    // invite counter, as in `@/server/auth/plan`: there only the owner rule is checked.
    const invitationId = crypto.randomUUID();
    if (await hasBillingTables(tx)) {
      try {
        await deps.door(tx).check({
          invitationId,
          teamId: latest.teamId,
          orgId,
          inviterId: deps.actorUserId,
          email,
          role: latest.role ?? 'member',
          ...(deps.sessionId ? { sessionId: deps.sessionId } : {}),
        });
      } catch (error: unknown) {
        throw fromSharedDoor(error);
      }
    } else {
      if (process.env.KITSTAK_CORE_ROLE_APPS?.trim())
        throw new AppError('FORBIDDEN', 'The shared invitation service is unavailable.');
      await requireMayResendInvite(tx, { orgId, actorUserId: deps.actorUserId, role: latest.role });
    }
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
        id: invitationId,
        organizationId: orgId,
        email,
        role: latest.role,
        teamId: latest.teamId,
        status: 'pending',
        expiresAt: new Date(now.getTime() + INVITE_TTL_MS),
        createdAt: now,
        inviterId: deps.actorUserId,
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
  await deps.door(db).send({
    invitationId: fresh.row.id,
    orgId: fresh.row.organizationId,
    orgName: fresh.orgName,
    email: fresh.row.email,
    inviterName: fresh.inviterName,
    expiresAt: fresh.row.expiresAt,
  });
  return { email: fresh.row.email, expiresAt: fresh.row.expiresAt };
}
