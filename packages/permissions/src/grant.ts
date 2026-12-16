/**
 * Who may hand out a role (T-20 PR-8 and PR-9). Pure. F-110's rule in every app: you grant only permissions you
 * hold, and cannot lift restrictions you carry (your own role can only gain what you already hold); only an owner
 * makes an owner; a sensitive (H) permission is granted only by an org owner or admin with a fresh session, never
 * by a token, and never through the default role new members get.
 */
import { effectivePermissions, fieldDenies } from './effective';
import { isSensitive } from './registry';
import type { App, Principal } from './types';

export interface GrantRequest {
  readonly app: App;
  /** The permissions the role would hold after the change. */
  readonly permissions: readonly string[];
  /** Denies carried by the grant itself. Built-in templates carry none. */
  readonly denies?: readonly string[];
  /** Field deny rules the role would no longer carry (lifting a restriction). */
  readonly liftsDenies?: readonly string[];
  /** The role makes its holder the app's owner. */
  readonly makesOwner?: boolean;
  /** The role is the default every new member gets. */
  readonly isDefault?: boolean;
}

export interface Grantor {
  readonly principal: Principal;
  /** The grantor's org role is owner or admin. */
  readonly orgOwnerOrAdmin: boolean;
  /** The grantor is the app's owner. */
  readonly appOwner: boolean;
  /** The session signed in recently enough for a sensitive change (the Portal token rule). */
  readonly freshSession: boolean;
}

export type GrantRefusal =
  | { readonly code: 'token' }
  | { readonly code: 'owner_only' }
  | { readonly code: 'not_held'; readonly permissions: readonly string[] }
  | { readonly code: 'restriction_held'; readonly denies: readonly string[] }
  | { readonly code: 'sensitive_default'; readonly permissions: readonly string[] }
  | { readonly code: 'sensitive_needs_owner_or_admin'; readonly permissions: readonly string[] }
  | { readonly code: 'sensitive_needs_fresh_session'; readonly permissions: readonly string[] };

/** Null when the grantor may make the change, else the first rule that refuses it. */
export function grantRefusal(grantor: Grantor, request: GrantRequest): GrantRefusal | null {
  if (grantor.principal.kind !== 'session') return { code: 'token' };
  if (request.makesOwner && !grantor.appOwner) return { code: 'owner_only' };
  const held = effectivePermissions(grantor.principal, request.app);
  const notHeld = request.permissions.filter((p) => !held.has(p));
  if (notHeld.length) return { code: 'not_held', permissions: notHeld };
  // A new grant cannot expose fields the grantor cannot see. Never rely on
  // separate, revocable assignments of the recipient to constrain this grant.
  // Pure revocations only need to check restrictions being explicitly lifted.
  const carried = new Set(request.denies);
  const removed = new Set(request.liftsDenies);
  const lifted = fieldDenies(grantor.principal, request.app).filter(
    (deny) => removed.has(deny) || (request.permissions.length > 0 && !carried.has(deny)),
  );
  if (lifted.length) return { code: 'restriction_held', denies: lifted };
  const sensitive = request.permissions.filter(isSensitive);
  if (sensitive.length && request.isDefault) return { code: 'sensitive_default', permissions: sensitive };
  if (sensitive.length && !grantor.orgOwnerOrAdmin)
    return { code: 'sensitive_needs_owner_or_admin', permissions: sensitive };
  if (sensitive.length && !grantor.freshSession)
    return { code: 'sensitive_needs_fresh_session', permissions: sensitive };
  return null;
}
