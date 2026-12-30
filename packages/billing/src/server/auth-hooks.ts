/**
 * Billing rules for the shared Better Auth organization endpoints (docs/billing/CONTRACTS.md section
 * 15.2). Every app that mounts Better Auth passes this to `createAuth({ organization: ... })`, so the
 * seat limit and the invite email hold at every door (auth review 2026-11-11: a rule for the shared
 * `core` tables belongs in a package). Deleting an organization is closed for everyone by
 * `@kitstak/auth` itself (F-120, `org-delete-guard.ts`), so there is no delete hook here.
 */
import type { OrganizationPluginExtras } from '@kitstak/auth/options';
import type { BetterAuthPlugin } from 'better-auth';
import { APIError, createAuthMiddleware, getSessionFromCtx } from 'better-auth/api';
import { and, eq, sql } from 'drizzle-orm';
import {
  billingEmails,
  billingManagers,
  billingSubscriptions,
  invitation as invitationTable,
  member,
  organization,
  session as authSession,
  team,
  user,
} from '@kitstak/db/schema';
import { isLiveSubscriptionStatus } from '../plan-state';
import type { BillingDb, BillingReadDb } from './db';
import {
  canAcceptInvitationGrant,
  canChangeMembership,
  canDelegateInheritedRoles,
  coreAccess,
  isFresh,
  templateFor,
  usesCoreRoles,
} from '@kitstak/db/member-roles';
import { sendEmailNow } from '../emails/send';
import { signInviteProof } from './invite-proof';
import { enforceRateLimit } from './rate-limit';
import { hasBillingRole, isActiveRole, isFreeRole, roleParts, usesSeat } from './roles';
import { checkSeatAvailable } from './usage';

type Hooks = NonNullable<OrganizationPluginExtras['organizationHooks']>;

function seatError(message: string): APIError {
  return new APIError('FORBIDDEN', { code: 'SEAT_LIMIT_REACHED', message });
}

/** An invite this young was written by the request that is asking. Longer than any request may take. */
const NEW_INVITE_MS = 5 * 60_000;

/** Refused after the write: another request took the last seat at the same moment (DB-05). */
const SEAT_JUST_TAKEN_MESSAGE =
  'Someone else took the last seat just now. Add a seat in Billing, then try again.';

/**
 * Inviting needs a verified email (SPEC 5.4), and the rule sits here so it holds at every door, not
 * only in the Portal form. Without it anyone could make an account with a made up address and have
 * KitStak send branded mail to strangers.
 *
 * Decision for older accounts: people who joined before email codes existed were never asked to
 * verify, and the CRM has no screen for it. Accounts made before this day may keep inviting. Every
 * account made on or after it must verify first. If the launch is later than this day, move the
 * date to the launch day (docs/billing/GO-LIVE.md).
 */
export const INVITE_NEEDS_VERIFIED_EMAIL_SINCE = new Date('2026-11-23T00:00:00.000Z');

/** Invite emails one organization may send in a day. A paid plan is also held by its seat count. */
export const INVITES_PER_DAY = { withoutPlan: 50, withPlan: 500 } as const;

/** Refused: an invite can only be accepted by the person who owns the invited mailbox (review round 4). */
export const INVITE_NEEDS_PROVEN_MAILBOX_CODE = 'INVITE_NEEDS_PROVEN_MAILBOX';
/** The one sentence a refused person reads, at every door. */
export const INVITE_NEEDS_PROVEN_MAILBOX_MESSAGE =
  'Open the link in your invite email to join. That shows the email is yours.';

/* ===== only an owner can add or remove a billing manager (SPEC P15, review round 3) ===== */

/** The one sentence a refused person reads, at every door. */
export const BILLING_ROLE_OWNER_ONLY_MESSAGE = 'Only an owner can add or remove a billing manager.';

function ownerOnlyError(): APIError {
  return new APIError('FORBIDDEN', {
    code: 'BILLING_ROLE_OWNER_ONLY',
    message: BILLING_ROLE_OWNER_ONLY_MESSAGE,
  });
}

/** A role as the endpoints take it: 'admin', 'admin,billing' or ['admin', 'billing']. */
function roleText(role: unknown): string {
  if (Array.isArray(role)) return role.filter((part): part is string => typeof part === 'string').join(',');
  return typeof role === 'string' ? role : '';
}

/** True when the role list names the billing role, whatever else it names. */
function namesBillingRole(role: unknown): boolean {
  return hasBillingRole(roleText(role));
}

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Throws BILLING_ROLE_OWNER_ONLY unless this person is an active owner of this organization. Read
 * fresh from `core.member`, never from a cached session or from anything the request says.
 */
export async function requireOwnerForBillingRole(
  db: BillingReadDb,
  input: { orgId: string | null | undefined; actorUserId: string | null | undefined },
): Promise<void> {
  if (
    !input.orgId ||
    !input.actorUserId ||
    !UUID_SHAPE.test(input.orgId) ||
    !UUID_SHAPE.test(input.actorUserId)
  )
    throw ownerOnlyError();
  const [row] = await db
    .select({ role: member.role })
    .from(member)
    .where(and(eq(member.organizationId, input.orgId), eq(member.userId, input.actorUserId)));
  if (!row || !isActiveRole(row.role) || !roleParts(row.role).includes('owner')) throw ownerOnlyError();
  if (usesCoreRoles('core')) {
    const access = await coreAccess(db, input.orgId, input.actorUserId, roleParts(row.role));
    if (!access.hasTemplate('owner') || !access.can('core.billing.assign_managers')) throw ownerOnlyError();
  }
}

/** The doors of the shared organization API where a billing manager can be added or removed. */
export type BillingRoleDoor =
  | { readonly door: 'invite'; readonly orgId: string | null; readonly role: unknown }
  | { readonly door: 'update_role'; readonly memberId: unknown; readonly role: unknown }
  | { readonly door: 'remove_member'; readonly orgId: string | null; readonly memberIdOrEmail: unknown }
  | { readonly door: 'cancel_invite'; readonly invitationId: unknown };

/**
 * The rule itself, for one request at one door: a change that gives the billing role to someone, or
 * takes it from someone, is refused unless the acting person is an active owner of that
 * organization. Anything that does not touch the billing role passes untouched, so the other
 * rules of the organization API (who may invite, who may change roles) stay as they are.
 *
 * It looks only at the database: the target member, the target invitation and the acting person's
 * own member row. Nothing is written here, so a refusal leaves no trace.
 */
export async function guardBillingRoleChange(
  db: BillingReadDb,
  actorUserId: string | null | undefined,
  request: BillingRoleDoor,
): Promise<void> {
  switch (request.door) {
    case 'invite': {
      if (!namesBillingRole(request.role)) return;
      await requireOwnerForBillingRole(db, { orgId: request.orgId, actorUserId });
      return;
    }
    case 'update_role': {
      if (typeof request.memberId !== 'string' || !UUID_SHAPE.test(request.memberId)) return;
      const [target] = await db
        .select({ orgId: member.organizationId, role: member.role })
        .from(member)
        .where(eq(member.id, request.memberId));
      // An unknown member is the endpoint's own error to give.
      if (!target) return;
      if (hasBillingRole(target.role) === namesBillingRole(request.role)) return;
      await requireOwnerForBillingRole(db, { orgId: target.orgId, actorUserId });
      return;
    }
    case 'remove_member': {
      const key = typeof request.memberIdOrEmail === 'string' ? request.memberIdOrEmail.trim() : '';
      if (key === '' || !request.orgId || !UUID_SHAPE.test(request.orgId)) return;
      const rows = key.includes('@')
        ? await db
            .select({ userId: member.userId, role: member.role })
            .from(member)
            .innerJoin(user, eq(member.userId, user.id))
            .where(and(eq(member.organizationId, request.orgId), eq(user.email, key.toLowerCase())))
        : UUID_SHAPE.test(key)
          ? await db
              .select({ userId: member.userId, role: member.role })
              .from(member)
              .where(and(eq(member.organizationId, request.orgId), eq(member.id, key)))
          : [];
      const target = rows[0];
      if (!target) return;
      let manager = hasBillingRole(target.role);
      if (!manager) {
        const [granted] = await db
          .select({ userId: billingManagers.userId })
          .from(billingManagers)
          .where(and(eq(billingManagers.orgId, request.orgId), eq(billingManagers.userId, target.userId)));
        manager = granted !== undefined;
      }
      if (!manager) return;
      await requireOwnerForBillingRole(db, { orgId: request.orgId, actorUserId });
      return;
    }
    case 'cancel_invite': {
      if (typeof request.invitationId !== 'string' || !UUID_SHAPE.test(request.invitationId)) return;
      const [invite] = await db
        .select({
          orgId: invitationTable.organizationId,
          role: invitationTable.role,
          status: invitationTable.status,
        })
        .from(invitationTable)
        .where(eq(invitationTable.id, request.invitationId));
      if (!invite || invite.status !== 'pending' || !namesBillingRole(invite.role)) return;
      await requireOwnerForBillingRole(db, { orgId: invite.orgId, actorUserId });
      return;
    }
  }
}

// Personal session and invitation acceptance/rejection routes authenticate the
// user directly. These routes act on an existing organization's protected data.
const CORE_ROUTES = new Map<string, string[]>([
  ['/organization/leave', []],
  ['/organization/update', ['core.org.update']],
  ['/organization/get-organization', ['core.org.read']],
  [
    '/organization/get-full-organization',
    ['core.org.read', 'core.members.read', 'core.teams.read', 'core.invitations.create'],
  ],
  ['/organization/list-members', ['core.members.read']],
  ['/organization/get-active-member-role', ['core.members.read']],
  ['/organization/list-user-teams', ['core.teams.read', 'core.members.update']],
  ['/organization/list-invitations', ['core.invitations.create']],
  ['/organization/invite-member', ['core.invitations.create']],
  ['/organization/update-member-role', ['core.members.update']],
  ['/organization/remove-member', ['core.members.delete']],
  ['/organization/cancel-invitation', ['core.invitations.cancel']],
  ['/organization/create-team', ['core.teams.create']],
  ['/organization/remove-team', ['core.teams.delete']],
  ['/organization/update-team', ['core.teams.update']],
  ['/organization/add-team-member', ['core.teams.update']],
  ['/organization/remove-team-member', ['core.teams.update']],
  ['/organization/list-teams', ['core.teams.read']],
  ['/organization/list-team-members', ['core.teams.read', 'core.members.read']],
]);

function forbidden(): never {
  throw new APIError('FORBIDDEN', {
    code: 'CORE_PERMISSION_DENIED',
    message: 'You do not have access to this organization action.',
  });
}

function uuid(value: unknown): string {
  if (typeof value !== 'string' || !UUID_SHAPE.test(value)) forbidden();
  return value;
}

async function requireCoreAction(
  db: BillingReadDb,
  path: string,
  actor: string,
  active: { activeOrganizationId?: string | null; activeTeamId?: string | null },
  body: Record<string, unknown>,
  query: Record<string, unknown>,
  signedInAt?: Date | string | null,
) {
  const permissions = CORE_ROUTES.get(path);
  if (!permissions) forbidden();
  // These two endpoints also serve personal, potentially cross-organization
  // queries. Only looking up another member is an administrative read.
  if (
    (path === '/organization/list-user-teams' || path === '/organization/get-active-member-role') &&
    (!query.userId || query.userId === actor)
  )
    return;
  let target: unknown = active.activeOrganizationId;
  const reads = path.startsWith('/organization/get-') || path.startsWith('/organization/list-');
  if (reads) {
    target = query.organizationId || target;
    if (
      query.organizationSlug &&
      [
        '/organization/get-organization',
        '/organization/get-active-member-role',
        '/organization/get-full-organization',
        '/organization/list-members',
      ].includes(path)
    ) {
      if (typeof query.organizationSlug !== 'string') forbidden();
      const [row] = await db
        .select({ id: organization.id })
        .from(organization)
        .where(eq(organization.slug, query.organizationSlug));
      target = row?.id;
    }
  } else if (path === '/organization/update-team') {
    target = (body.data as { organizationId?: unknown } | undefined)?.organizationId || target;
  } else {
    target = body.organizationId || target;
  }
  if (path === '/organization/cancel-invitation') {
    const [invite] = await db
      .select({ orgId: invitationTable.organizationId })
      .from(invitationTable)
      .where(eq(invitationTable.id, uuid(body.invitationId)));
    target = invite?.orgId;
  }
  if (path === '/organization/list-team-members') {
    const [row] = await db
      .select({ orgId: team.organizationId })
      .from(team)
      .where(eq(team.id, uuid(query.teamId || active.activeTeamId)));
    target = row?.orgId;
  }
  const orgId = uuid(target);
  const [memberRow] = await db
    .select({ role: member.role })
    .from(member)
    .where(and(eq(member.organizationId, orgId), eq(member.userId, uuid(actor))));
  if (!memberRow || !isActiveRole(memberRow.role)) forbidden();
  const access = await coreAccess(db, orgId, actor, roleParts(memberRow.role));
  if (!permissions.every(access.can)) forbidden();
  if (
    path === '/organization/leave' &&
    !(await canChangeMembership(db, {
      orgId,
      actorId: actor,
      targetId: actor,
      action: 'remove',
      signedInAt: signedInAt ?? null,
    }))
  )
    forbidden();
  if (
    [
      '/organization/update-team',
      '/organization/remove-team',
      '/organization/add-team-member',
      '/organization/remove-team-member',
    ].includes(path)
  ) {
    const [row] = await db
      .select({ id: team.id })
      .from(team)
      .where(and(eq(team.id, uuid(body.teamId)), eq(team.organizationId, orgId)));
    if (!row) forbidden();
  }
  if (path === '/organization/invite-member' && body.teamId && !access.can('core.teams.update')) forbidden();
  let targetId: string | undefined;
  let previous: string[] = [];
  if (path === '/organization/update-member-role' || path === '/organization/remove-member') {
    const key = path === '/organization/update-member-role' ? body.memberId : body.memberIdOrEmail;
    const [row] = await db
      .select({ role: member.role, userId: member.userId })
      .from(member)
      .innerJoin(user, eq(member.userId, user.id))
      .where(
        and(
          eq(member.organizationId, orgId),
          typeof key === 'string' && key.includes('@')
            ? eq(user.email, key.trim().toLowerCase())
            : eq(member.id, uuid(key)),
        ),
      );
    if (!row) forbidden();
    targetId = row.userId;
    if (
      !(await canChangeMembership(db, {
        orgId,
        actorId: actor,
        targetId,
        action: path === '/organization/remove-member' ? 'remove' : 'update',
        keepsOwner: roleParts(roleText(body.role)).includes('owner'),
        signedInAt: signedInAt ?? null,
      }))
    )
      forbidden();
    previous = roleParts(row.role);
  }
  if (path === '/organization/invite-member' || path === '/organization/update-member-role') {
    const roles = roleParts(roleText(body.role));
    if (!roles.length) forbidden();
    for (const role of roles) {
      const template = templateFor('core', 'core.' + role);
      if (
        !template ||
        (role === 'owner' && !access.hasTemplate('owner')) ||
        !template.permissions.every(access.can) ||
        (signedInAt !== undefined && !access.canDelegate(role, signedInAt))
      )
        forbidden();
    }
    if (
      signedInAt !== undefined &&
      !(await canDelegateInheritedRoles(db, {
        orgId,
        actorId: actor,
        ...(targetId ? { targetId } : {}),
        previous,
        next: roles,
        orgOwnerOrAdmin: access.hasTemplate('owner') || access.hasTemplate('admin'),
        signedInAt,
      }))
    )
      forbidden();
  }
}

const MEMBERSHIP_WRITES = new Set([
  '/organization/invite-member',
  '/organization/update-member-role',
  '/organization/remove-member',
]);

// Product grants can be issued or deleted before the Core reader switches.
function requiresRoleCheck(path: string): boolean {
  return usesCoreRoles('core')
    ? CORE_ROUTES.has(path)
    : (MEMBERSHIP_WRITES.has(path) || path === '/organization/leave') &&
        !!process.env.KITSTAK_CORE_ROLE_APPS?.trim();
}

// PR-8: the recipient cannot prove the inviter's fresh sign-in. Store a short-lived,
// server-only verification bound to this exact invitation. Missing proof can never
// authorize sensitive grants. Direct writers reserve the UUID in their transaction.
async function rememberFreshInvite(
  db: BillingReadDb,
  invite: {
    id: string;
    organizationId: string;
    inviterId: string;
    email: string;
    role: string;
    teamId?: string | null;
  },
  signedInAt: Date | string | null | undefined,
) {
  if (!isFresh(signedInAt)) return;
  await db.execute(sql`insert into core.verification(identifier,value,expires_at)
    values (${'invite-grant:' + invite.id},
      jsonb_build_array(${invite.organizationId}::uuid,${invite.inviterId}::uuid,lower(${invite.email.trim()}::text),${invite.role}::text,${invite.teamId ?? null}::text)::text,
      now()+interval '7 days')`);
}

/**
 * Runs `guardBillingRoleChange` before the organization endpoints, on every instance that mounts the
 * shared sign in API across all seven apps. It is a plugin and not an organization
 * hook because the hooks for a role change and for removing a member are not told who is acting.
 * Core actions require a live session. Better Auth also runs its own restrictions.
 */
export function billingRoleGuardPlugin(db: BillingReadDb): BetterAuthPlugin {
  return {
    id: 'kitstak-billing-role-guard',
    hooks: {
      before: [
        {
          matcher: (ctx) =>
            typeof ctx.path === 'string' &&
            (ctx.path === '/organization/cancel-invitation' ||
              MEMBERSHIP_WRITES.has(ctx.path) ||
              requiresRoleCheck(ctx.path)),
          handler: createAuthMiddleware(async (ctx) => {
            const body = (ctx.body ?? {}) as Record<string, unknown>;
            const session = await getSessionFromCtx(ctx).catch(() => null);
            const checkGrants = requiresRoleCheck(ctx.path ?? '');
            if (!session) {
              if (checkGrants) forbidden();
              return;
            }
            if (checkGrants) {
              await requireCoreAction(
                db,
                ctx.path ?? '',
                session.user.id,
                session.session as { activeOrganizationId?: string | null; activeTeamId?: string | null },
                body,
                (ctx.query ?? {}) as Record<string, unknown>,
                session.session.createdAt ?? null,
              );
            }
            const activeOrgId =
              (session.session as { activeOrganizationId?: string | null }).activeOrganizationId ?? null;
            const orgId =
              typeof body.organizationId === 'string' && body.organizationId !== ''
                ? body.organizationId
                : activeOrgId;
            const actor = session.user.id;
            switch (ctx.path) {
              case '/organization/invite-member':
                await guardBillingRoleChange(db, actor, { door: 'invite', orgId, role: body.role });
                return;
              case '/organization/update-member-role':
                await guardBillingRoleChange(db, actor, {
                  door: 'update_role',
                  memberId: body.memberId,
                  role: body.role,
                });
                return;
              case '/organization/remove-member':
                await guardBillingRoleChange(db, actor, {
                  door: 'remove_member',
                  orgId,
                  memberIdOrEmail: body.memberIdOrEmail,
                });
                return;
              case '/organization/cancel-invitation':
                await guardBillingRoleChange(db, actor, {
                  door: 'cancel_invite',
                  invitationId: body.invitationId,
                });
                return;
            }
          }),
        },
      ],
      after: [
        {
          matcher: (ctx) =>
            ctx.path === '/organization/invite-member' && !!process.env.KITSTAK_CORE_ROLE_APPS?.trim(),
          handler: createAuthMiddleware(async (ctx) => {
            const result = ctx.context.returned;
            if (!result || typeof result !== 'object' || result instanceof Error || !('id' in result)) return;
            const session = await getSessionFromCtx(ctx);
            if (!session) return;
            const body = (ctx.body ?? {}) as Record<string, unknown>;
            const active = session.session as { activeOrganizationId?: string | null };
            const orgId = uuid(body.organizationId ?? active.activeOrganizationId);
            const teamId = Array.isArray(body.teamId)
              ? body.teamId.join(',')
              : typeof body.teamId === 'string'
                ? body.teamId
                : null;
            // Bind the proof to the checked request, even when Better Auth resends an existing invite.
            await rememberFreshInvite(
              db,
              {
                id: uuid(result.id),
                organizationId: orgId,
                inviterId: session.user.id,
                email: String(body.email),
                role: roleText(body.role),
                teamId,
              },
              session.session.createdAt,
            );
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin;
}

/** The outbox key of an invitation's email. One invitation, one email. */
export function inviteEmailKey(invitationId: string): string {
  return `invite:${invitationId}`;
}

/**
 * Has the invite email left? 'sent' once the mail provider took it, 'queued' while it waits for
 * the job (the provider was down or this app has no mail key), 'failed' when it could not be sent.
 * The page that says "Invite sent" asks this first, so the word is true (review round 4).
 */
export async function inviteEmailStatus(
  db: Pick<BillingDb, 'select'>,
  invitationId: string,
): Promise<'sent' | 'queued' | 'failed' | 'none'> {
  const [row] = await db
    .select({ status: billingEmails.status })
    .from(billingEmails)
    .where(eq(billingEmails.dedupeKey, inviteEmailKey(invitationId)));
  if (!row) return 'none';
  return row.status === 'sent' ? 'sent' : row.status === 'failed' ? 'failed' : 'queued';
}

export function billingOrganizationOptions(input: {
  db: BillingDb;
  portalUrl: string;
  allowAll: () => boolean;
  /**
   * The shared auth secret (`BETTER_AUTH_SECRET`). With it, the invite link carries a proof that
   * only the invited mailbox has, and accepting from that link marks the email verified. Without it
   * invites still work; the person verifies with a code like anyone else.
   */
  inviteSecret?: string;
  /** Overrides `INVITE_NEEDS_VERIFIED_EMAIL_SINCE` (tests). */
  verifiedEmailSince?: Date;
  /**
   * The mail settings the invite email is sent with (`RESEND_API_KEY`, `EMAIL_FROM`, ...). Default:
   * `process.env`. The Portal passes its checked env, so a blank line in an env file never counts
   * as a key.
   */
  emailEnv?: NodeJS.ProcessEnv;
  /**
   * True for an app that checks and writes the invite in one transaction (`inviteDoor`). The seat is
   * held by that transaction, so it is not counted again after the write.
   */
  seatHeldByCaller?: boolean;
}): OrganizationPluginExtras {
  const { db } = input;
  const portalUrl = input.portalUrl.replace(/\/+$/, '');
  const verifiedSince = input.verifiedEmailSince ?? INVITE_NEEDS_VERIFIED_EMAIL_SINCE;

  /** Throws EMAIL_NOT_VERIFIED when the inviter must verify first. Read fresh, never from a cached session. */
  async function requireVerifiedInviter(inviterId: string): Promise<void> {
    const [person] = await db
      .select({ emailVerified: user.emailVerified, createdAt: user.createdAt })
      .from(user)
      .where(eq(user.id, inviterId));
    if (!person)
      throw new APIError('FORBIDDEN', {
        code: 'EMAIL_NOT_VERIFIED',
        message: 'Verify your email first. Then you can invite people.',
      });
    if (person.emailVerified) return;
    if (person.createdAt.getTime() < verifiedSince.getTime()) return;
    throw new APIError('FORBIDDEN', {
      code: 'EMAIL_NOT_VERIFIED',
      message:
        'Verify your email first. Then you can invite people. Open the KitStak Portal to enter your code.',
    });
  }

  /**
   * Accepting an invite needs a proven mailbox (review round 4). The invitation id is not a secret:
   * owners and admins of the organization can read it. Signing up needs no proof of the mailbox
   * either. So without this rule an admin could read the id of an owner's open billing invite, make
   * an account with the invited address, accept, and hold a billing manager account that can cancel
   * the plan.
   *
   * Proven means `email_verified` on the account, read fresh from the database. A person gets it
   * from the emailed code, or from the link in the invite email itself: the Portal checks the proof
   * in that link (`invite-proof.ts`) and marks the address verified right before it accepts. So the
   * real invited person joins with one click and no code, and nobody else can take the invite. The
   * rule holds for every role, at every app, because every app mounts these hooks.
   */
  async function requireProvenMailbox(userId: string): Promise<void> {
    const [person] = await db
      .select({ emailVerified: user.emailVerified })
      .from(user)
      .where(eq(user.id, userId));
    if (person?.emailVerified === true) return;
    throw new APIError('FORBIDDEN', {
      code: INVITE_NEEDS_PROVEN_MAILBOX_CODE,
      message: INVITE_NEEDS_PROVEN_MAILBOX_MESSAGE,
    });
  }

  /** Throws INVITE_LIMIT_REACHED when the organization sent too many invites today. */
  async function countInvite(orgId: string): Promise<void> {
    const max = (await hasPaidPlan(orgId)) ? INVITES_PER_DAY.withPlan : INVITES_PER_DAY.withoutPlan;
    const allowed = await enforceRateLimit(db, {
      key: `billing:invite-day:${orgId}`,
      windowSeconds: 86_400,
      max,
    });
    if (!allowed) {
      throw new APIError('TOO_MANY_REQUESTS', {
        code: 'INVITE_LIMIT_REACHED',
        message: `Your team sent ${max} invites today. That is the most for one day. Try again tomorrow, or talk to us if you need more.`,
      });
    }
  }

  async function hasPaidPlan(orgId: string): Promise<boolean> {
    const [row] = await db
      .select({ status: billingSubscriptions.status })
      .from(billingSubscriptions)
      .where(eq(billingSubscriptions.orgId, orgId));
    return row !== undefined && isLiveSubscriptionStatus(row.status);
  }

  /** Throws SEAT_LIMIT_REACHED when the plan has no room. No limits without a paid plan. */
  async function requireSeat(
    orgId: string,
    role: string,
    ignore?: { invitationId?: string; inviteEmail?: string },
  ): Promise<void> {
    if (isFreeRole(role)) return;
    if (!(await hasPaidPlan(orgId))) return;
    const check = await checkSeatAvailable(db, {
      orgId,
      adding: 1,
      role,
      ...(ignore?.invitationId ? { ignoreInvitationId: ignore.invitationId } : {}),
      ...(ignore?.inviteEmail ? { ignoreInviteEmail: ignore.inviteEmail } : {}),
    });
    if (!check.ok) throw seatError(check.message);
  }

  /**
   * The organization endpoints check the seat and write in separate steps, so two requests at the same
   * moment can both find the last seat free (DB-05). So the seats are counted once more after the write,
   * one request at a time, and the one that finds too many gives its own seat back. Returns the sentence
   * to refuse with, or null when the seat is kept.
   */
  async function giveBackIfFull(
    orgId: string,
    role: string,
    giveBack: (tx: Pick<BillingDb, 'update'>) => Promise<void>,
  ): Promise<string | null> {
    if (isFreeRole(role)) return null;
    if (!(await hasPaidPlan(orgId))) return null;
    return db.transaction(async (tx) => {
      const check = await checkSeatAvailable(tx, { orgId, adding: 0, role });
      if (check.ok) return null;
      await giveBack(tx);
      return check.message;
    });
  }

  /**
   * Asked before the invite email leaves, and again when the endpoint is about to answer. Once the
   * email is in the outbox the seat was kept, so a later request can never take it away.
   */
  async function refuseInvite(invite: {
    id: string;
    organizationId: string;
    role?: string | null;
  }): Promise<string | null> {
    if (input.seatHeldByCaller || isFreeRole(invite.role ?? 'member')) return null;
    if (!UUID_SHAPE.test(invite.id) || !(await hasPaidPlan(invite.organizationId))) return null;
    if ((await inviteEmailStatus(db, invite.id)) !== 'none') return null;
    const [row] = await db
      .select({ status: invitationTable.status, createdAt: invitationTable.createdAt })
      .from(invitationTable)
      .where(eq(invitationTable.id, invite.id));
    // An older invite that is sent again was counted when it was made. It keeps its seat.
    if (!row || row.createdAt.getTime() < Date.now() - NEW_INVITE_MS) return null;
    // Given back a moment ago, before the email.
    if (row.status === 'canceled') return SEAT_JUST_TAKEN_MESSAGE;
    return giveBackIfFull(invite.organizationId, invite.role ?? 'member', async (tx) => {
      await tx
        .update(invitationTable)
        .set({ status: 'canceled' })
        .where(and(eq(invitationTable.id, invite.id), eq(invitationTable.status, 'pending')));
    });
  }

  const organizationHooks: Hooks = {
    beforeCreateInvitation: async ({ invitation, inviter, organization }) => {
      if (usesCoreRoles('core'))
        await requireCoreAction(
          db,
          '/organization/invite-member',
          inviter.id,
          {},
          { organizationId: organization.id, role: invitation.role },
          {},
        );
      // First, so a refused person learns nothing else about the organization.
      await guardBillingRoleChange(db, inviter.id, {
        door: 'invite',
        orgId: organization.id,
        role: invitation.role,
      });
      await requireVerifiedInviter(inviter.id);
      // Inviting the same address again replaces the open invite, so that one is not counted twice.
      await requireSeat(organization.id, invitation.role, { inviteEmail: invitation.email });
      // Last, so a refused invite does not use up the day's count.
      await countInvite(organization.id);
    },

    afterCreateInvitation: async ({ invitation, organization }) => {
      const refusal = await refuseInvite({
        id: invitation.id,
        organizationId: organization.id,
        role: invitation.role,
      });
      if (refusal) throw seatError(refusal);
    },

    beforeAddMember: async ({ member: adding, user: person, organization }) => {
      // Adding a member directly is a server only call, and this hook is not told who asked for it.
      // So the billing role can never be handed out this way: it goes through a billing invite or
      // a role change, where the acting owner is checked.
      if (namesBillingRole(adding.role)) throw ownerOnlyError();
      // Better Auth's server-only addMember supplies no grantor to authorize.
      // Core provisioning uses the checked invitation flow instead.
      if (process.env.KITSTAK_CORE_ROLE_APPS?.trim()) forbidden();
      // A person with an open invite who is added directly would be counted twice without this.
      await requireSeat(organization.id, adding.role, { inviteEmail: person.email });
    },

    beforeAcceptInvitation: async ({ invitation, user: person, organization }) => {
      // First: only the person who owns the invited mailbox may accept (review round 4).
      await requireProvenMailbox(person.id);
      if (process.env.KITSTAK_CORE_ROLE_APPS?.trim()) {
        const orgId = organization.id;
        const actorId = invitation.inviterId;
        const role = invitation.role ?? 'member';
        if (!(await canAcceptInvitationGrant(db, { orgId, actorId, role, invitationId: invitation.id })))
          forbidden();
        await guardBillingRoleChange(db, actorId, { door: 'invite', orgId, role });
      }
      // The seat was held by the invite itself. Accepting only fails if the plan shrank since.
      await requireSeat(organization.id, invitation.role ?? 'member', { invitationId: invitation.id });
    },

    beforeUpdateMemberRole: async ({ member: current, newRole, organization }) => {
      // Suspended members must use the protected reactivation path.
      if (/(^|,)\s*deactivated:/i.test(current.role)) forbidden();
      // Only a move from a free role to a paid one needs a new seat.
      if (usesSeat(current.role) || !usesSeat(newRole)) return;
      await requireSeat(organization.id, newRole);
    },

    afterUpdateMemberRole: async ({ member: current, previousRole, organization }) => {
      if (usesSeat(previousRole) || !usesSeat(current.role)) return;
      const refusal = await giveBackIfFull(organization.id, current.role, async (tx) => {
        // A role that someone changed again in between stays as they set it.
        await tx
          .update(member)
          .set({ role: previousRole })
          .where(and(eq(member.id, current.id), eq(member.role, current.role)));
      });
      if (refusal) throw seatError(refusal);
    },
  };

  return {
    organizationHooks,
    guardPlugins: [billingRoleGuardPlugin(db)],
    sendInvitationEmail: async (data) => {
      // No email for an invite that found no seat. The endpoint refuses it right after this.
      if (await refuseInvite({ id: data.id, organizationId: data.organization.id, role: data.role })) return;
      const expiresAt =
        data.invitation.expiresAt instanceof Date
          ? data.invitation.expiresAt
          : new Date(data.invitation.expiresAt);
      // An invite is mail a person is waiting for, like a code (review round 4): it goes out at
      // once, not with the one minute job. `sendEmailNow` writes the outbox row first, so when the
      // mail provider is down, or this app has no mail key of its own, the row stays queued and
      // the job sends it a little later. Nothing is lost either way.
      try {
        const sent = await sendEmailNow(
          db,
          {
            orgId: data.organization.id,
            to: data.email,
            template: 'invitation',
            payload: {
              orgName: data.organization.name,
              portalUrl,
              inviterName: data.inviter.user.name,
              acceptUrl: input.inviteSecret
                ? `${portalUrl}/invite/${data.id}?t=${signInviteProof(input.inviteSecret, data.id, data.email)}`
                : `${portalUrl}/invite/${data.id}`,
              expiresAt: expiresAt.toISOString(),
            },
            dedupeKey: inviteEmailKey(data.id),
          },
          input.emailEnv ? { env: input.emailEnv } : undefined,
        );
        if (!sent.ok)
          console.error(
            `[billing] the invite email is not out yet and stays queued: ${sent.error ?? 'no detail'}`,
          );
      } catch (error: unknown) {
        // The invitation exists. A mail problem must not turn the invite into an error.
        console.error('[billing] could not send the invite email right now', error);
      }
    },
  };
}

/**
 * The shared invite door for an app that writes `core.invitation` itself instead of calling the
 * organization endpoint (the CRM "Invite members" dialog). Review round 5: that dialog skipped
 * every shared rule and sent no email, so a person invited from the CRM could not join.
 *
 * `check` runs the very rules of `beforeCreateInvitation`: only an owner hands out the billing
 * role, the inviter's own email must be verified, the plan must have a seat, and the day's count
 * of invites. Call it before the row is written, in the same transaction: the seat it finds is held until
 * that transaction ends. It throws the same `APIError`s the endpoint gives.
 * `send` mails the invite with the proof of the mailbox in its link, exactly as the endpoint does.
 * Call it after the row is committed.
 */
export interface InviteDoor {
  check(input: {
    orgId: string;
    inviterId: string;
    email: string;
    role: string;
    teamId?: string | null;
    invitationId?: string;
    signedInAt?: Date | string | null;
    sessionId?: string;
  }): Promise<void>;
  send(input: {
    invitationId: string;
    orgId: string;
    orgName: string;
    email: string;
    inviterName: string;
    expiresAt: Date;
  }): Promise<void>;
}

export function inviteDoor(input: Parameters<typeof billingOrganizationOptions>[0]): InviteDoor {
  const shared = billingOrganizationOptions({ ...input, seatHeldByCaller: true });
  const before = shared.organizationHooks?.beforeCreateInvitation;
  const mail = shared.sendInvitationEmail;
  return {
    async check({ orgId, inviterId, email, role, teamId = null, invitationId, signedInAt, sessionId }) {
      if (!before) return;
      if (process.env.KITSTAK_CORE_ROLE_APPS?.trim()) {
        if (sessionId !== undefined) {
          const [live] = await input.db
            .select({ createdAt: authSession.createdAt, expiresAt: authSession.expiresAt })
            .from(authSession)
            .where(and(eq(authSession.id, sessionId), eq(authSession.userId, inviterId)));
          if (!live || live.expiresAt.getTime() <= Date.now()) forbidden();
          signedInAt = live.createdAt;
        }
        await requireCoreAction(
          input.db,
          '/organization/invite-member',
          inviterId,
          {},
          { organizationId: orgId, role, teamId },
          {},
          signedInAt ?? null,
        );
      }
      // The hook reads the ids and the role, and everything else from the database.
      await before({
        invitation: { email: email.trim().toLowerCase(), role, organizationId: orgId, inviterId },
        inviter: { id: inviterId },
        organization: { id: orgId },
      } as unknown as Parameters<typeof before>[0]);
      if (invitationId && process.env.KITSTAK_CORE_ROLE_APPS?.trim()) {
        await rememberFreshInvite(
          input.db,
          { id: uuid(invitationId), organizationId: orgId, inviterId, email, role, teamId },
          signedInAt,
        );
      }
    },
    async send({ invitationId, orgId, orgName, email, inviterName, expiresAt }) {
      if (!mail) return;
      await mail(
        {
          id: invitationId,
          email: email.trim().toLowerCase(),
          organization: { id: orgId, name: orgName },
          inviter: { user: { name: inviterName } },
          invitation: { id: invitationId, expiresAt },
        } as unknown as Parameters<typeof mail>[0],
        undefined as unknown as Parameters<typeof mail>[1],
      );
    },
  };
}
