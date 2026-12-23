/**
 * The one common rule for sensitive (H) permissions (AZ-22, PR-8 and PR-9 in
 * `docs/architecture/PERMISSION_REGISTRY.md`, section 5.7). Pure.
 *
 *  1. You grant only what you hold, and lift only restrictions you do not carry (F-110).
 *  2. Only an app owner makes an owner.
 *  3. A sensitive permission is granted only by an organization owner or admin.
 *  4. That grantor signed in within `FRESH_SESSION_MS`.
 *  5. A token, device or job never grants.
 *  6. The default role new members get never holds a sensitive permission.
 *  7. A role that holds both halves of a `SOD_PAIRS` entry is flagged (`sodConflicts`).
 *
 * `grantRefusal` in `./grant` holds rules 1 to 6. Every grant path calls it through `sensitiveGrantRefusal` or
 * `defaultRoleRefusal`, which take the sign in time and not a ready made "fresh" flag, so no caller decides
 * freshness for itself. `test/sensitive-paths.test.ts` fails when a file writes a role table without this rule.
 */
import { grantRefusal, type GrantRefusal, type GrantRequest, type Grantor } from './grant';
import { isSensitive } from './registry';
import type { RoleAssignment } from './types';

/** How long after signing in a session may make a sensitive change. The shared sign in layer's `freshAge`. */
export const FRESH_SESSION_MS = 15 * 60_000;

/** When a session was made: a date, an ISO string or epoch milliseconds. */
export type SignedInAt = Date | string | number | null | undefined;

function millis(value: SignedInAt): number {
  if (value === null || value === undefined || value === '') return Number.NaN;
  return value instanceof Date ? value.getTime() : typeof value === 'number' ? value : Date.parse(value);
}

/**
 * True when the session was made at most `FRESH_SESSION_MS` before `now`. A missing, unreadable or future sign in
 * time is not fresh. Takes the sign in time or a session row (`createdAt`).
 */
export function isFresh(
  session: SignedInAt | { readonly createdAt?: SignedInAt },
  now: Date | number = Date.now(),
): boolean {
  const made = millis(
    session !== null && typeof session === 'object' && !(session instanceof Date)
      ? session.createdAt
      : session,
  );
  const age = millis(now) - made;
  return Number.isFinite(age) && age >= 0 && age <= FRESH_SESSION_MS;
}

/** Two permissions one person should not hold together. */
export interface SodPair {
  readonly id: string;
  readonly permissions: readonly [string, string];
  /** Shown by a role editor when a role holds both. */
  readonly warning: string;
}

/**
 * Separation of duties pairs. Only pairs the registry document names are listed: record rules (nobody approves
 * their own expense, a counter does not approve their own count) are checked on the record, not here.
 */
export const SOD_PAIRS: readonly SodPair[] = [
  {
    id: 'ledger.bills.approve_and_pay',
    permissions: ['ledger.bills.approve', 'ledger.bills.pay'],
    warning:
      'Assign bill approval and payment to different people. Selecting both permissions lets a person perform both duties when separate approval is off.',
  },
];

/** The pairs of `SOD_PAIRS` this set of permissions holds both halves of. */
export function sodConflicts(ids: Iterable<string>): readonly SodPair[] {
  const held = ids instanceof Set ? (ids as ReadonlySet<string>) : new Set(ids);
  return SOD_PAIRS.filter((pair) => pair.permissions.every((id) => held.has(id)));
}

/** The sensitive (H) permissions in a list. */
export function sensitiveOf(ids: readonly string[]): readonly string[] {
  return ids.filter(isSensitive);
}

/** A grantor before freshness is decided: the sign in time replaces `Grantor.freshSession`. */
export interface SensitiveGrantor extends Omit<Grantor, 'freshSession'> {
  /** When the grantor's session was made. Null for anything that is not a browser session. */
  readonly signedInAt: SignedInAt | { readonly createdAt?: SignedInAt };
}

/**
 * The grantor's standing for the rule. App owner is read from the registry: the grantor holds the app's owner
 * template. Organization owner or admin is read from the organization role the session carries, which is the
 * one input with no registry record in an app that does not load Core assignments. Kept here so app code
 * passes its facts in and compares no role name beside the rule.
 */
export function grantorStanding(
  app: string,
  assignments: readonly RoleAssignment[],
  orgRole: string | null | undefined,
): Pick<Grantor, 'appOwner' | 'orgOwnerOrAdmin'> {
  const owner = app + '.owner';
  return {
    appOwner: assignments.some((grant) => grant.role === owner && grant.permissions.length > 0),
    orgOwnerOrAdmin: orgRole === 'owner' || orgRole === 'admin',
  };
}

/** Null when the grantor may make the change, else the first rule of the common rule that refuses it. */
export function sensitiveGrantRefusal(
  grantor: SensitiveGrantor,
  request: GrantRequest,
  now: Date | number = Date.now(),
): GrantRefusal | null {
  const { signedInAt, ...rest } = grantor;
  return grantRefusal({ ...rest, freshSession: isFresh(signedInAt, now) }, request);
}

/** The common rule for the default role new members get: as a grant, and it holds no sensitive permission. */
export function defaultRoleRefusal(
  grantor: SensitiveGrantor,
  request: Omit<GrantRequest, 'isDefault' | 'makesOwner'>,
  now: Date | number = Date.now(),
): GrantRefusal | null {
  return sensitiveGrantRefusal(grantor, { ...request, isDefault: true }, now);
}

/** One sentence a person can act on, for each refusal. */
export function refusalMessage(refusal: GrantRefusal): string {
  switch (refusal.code) {
    case 'token':
      return 'Only a signed in person can change roles.';
    case 'owner_only':
      return 'Only an owner can make someone an owner.';
    case 'not_held':
      return 'You can grant only permissions you hold.';
    case 'restriction_held':
      return 'You cannot lift a restriction you carry.';
    case 'sensitive_default':
      return 'The default role cannot hold sensitive permissions. Give this role to people one at a time.';
    case 'sensitive_needs_owner_or_admin':
      return 'Only an organization owner or admin can grant sensitive permissions.';
    case 'sensitive_needs_fresh_session':
      return 'To grant sensitive permissions, sign in again first.';
  }
}
