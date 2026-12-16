/**
 * Shapes of the central permission model (T-08, brief section 18). Pure data, safe in client components.
 * Design: `docs/architecture/PERMISSION_REGISTRY.md` (T-20) sections 3 to 5 and decisions PR-1 to PR-12.
 */

import type { TokenPolicy, TokenRequest } from './token-policy';

export const APPS = ['core', 'portal', 'crm', 'wms', 'projects', 'pulse', 'crew', 'ledger'] as const;
export type App = (typeof APPS)[number];

/** H is sensitive (AZ-22): money posting, payroll and pay, inventory adjustment, deletion, roles, closed periods. */
export type Risk = 'H' | 'M' | 'L';

export interface PermissionDef extends TokenPolicy {
  /** `app.resource.action` (PR-1). The app is the first segment. */
  readonly id: string;
  readonly risk: Risk;
  /** The T-16 capability the permission belongs to (`CAPABILITY_REGISTRY.md`). */
  readonly capability: string;
  /** Projects only: the record the permission is checked on. */
  readonly level?: 'org' | 'project' | 'program';
  /** (U): the permission exists today but no server code checks it (PR-11). */
  readonly unchecked?: true;
  /** (new): today's check has no name; `today` names the function that makes it. */
  readonly unnamed?: true;
  /** Today's names, `model key` (`ledger invoice:write`, `better_auth member:update`, `fn canView`). */
  readonly today: readonly string[];
  readonly description: string;
}

/** Layer 1 (B 18.1): what the organization has of the app. */
export type Entitlement = 'full' | 'view_only' | 'locked';

/**
 * A scope on a role assignment (PR-6). `all` is explicit; an empty list means none. Kinds that span apps use Core
 * ids (`facility`, `customer`); app-only kinds (`site`, `crew`, `project`, `board`, `warehouse`, `client`) stay
 * in their app.
 */
export type ScopeValue = 'all' | readonly string[];
export type Scopes = Readonly<Record<string, ScopeValue>>;

/** One role a person holds (AZ-08, AZ-09): a template or a custom role, granted in one app. */
export interface RoleAssignment {
  /** The app that granted it. A permission of another app never comes from it (PR-5). */
  readonly app: App;
  /** Template id (`ledger.bookkeeper`) or `custom:<uuid>`. */
  readonly role: string;
  /** Registry ids the role grants. */
  readonly permissions: readonly string[];
  /** Field deny rules the role carries (PR-7), for example `wms.carrier_cost`. */
  readonly denies?: readonly string[];
  /**
   * Where the grant applies (PR-6, `inScope`). A kind the assignment does not name covers no record that has a place
   * of that kind, like an empty list; only an explicit `all` covers every place. A record with no scope at all is in
   * scope for any assignment.
   */
  readonly scopes?: Scopes;
}

export type Principal =
  | {
      readonly kind: 'session';
      readonly userId: string;
      readonly orgId: string;
      readonly assignments: readonly RoleAssignment[];
    }
  | {
      /** A platform token runs as its owner, intersected with the permissions its scopes allow (PR-10). */
      readonly kind: 'token';
      readonly userId: string;
      readonly orgId: string;
      readonly assignments: readonly RoleAssignment[];
      /** The registry ids today's scope lists allow (`tokenPermissions`). */
      readonly tokenAllows: readonly string[];
      /** The concrete endpoint being authorized. Omission fails closed. */
      readonly tokenRequest?: TokenRequest;
    }
  | {
      /** A kiosk or floor tablet bound to one site, acting for the person picked on it. */
      readonly kind: 'kiosk';
      readonly orgId: string;
      readonly siteId: string;
      readonly userId: string | null;
      readonly assignments: readonly RoleAssignment[];
    };

export interface ResourceRef {
  /** The org that owns the record. A record of another org reads as missing (404). */
  readonly orgId: string;
  /** The record's place for each scope kind (`{ site: 'a' }`). */
  readonly scope?: Readonly<Record<string, string | null>>;
}

export interface AuthorizeContext {
  /**
   * Layer 1 for the permission's own app. A cross-app read also needs the provider app's entitlement;
   * the caller checks that one (the bridges do), `authorize()` does not.
   */
  readonly entitlements: Readonly<Partial<Record<App, Entitlement>>> | 'gated';
  /** True when the permission writes (anything but a safe read). Defaults from the registry risk and name. */
  readonly write?: boolean;
  /**
   * Layer 6: state and separation of duties, evaluated last. Return a reason to refuse (409), or null. The rule
   * belongs to the domain (closed months, own expense); authorize only orders it after every other layer.
   */
  readonly state?: () => string | null;
}

export type Decision =
  | { readonly allow: true; readonly permission: string; readonly denies: readonly string[] }
  | {
      readonly allow: false;
      readonly permission: string;
      /** Which layer refused (section 5.1), so a test can tell. */
      readonly layer:
        'tenant' | 'entitlement' | 'permission' | 'token' | 'kiosk' | 'scope' | 'state' | 'unknown';
      /** The one response each layer gives. */
      readonly status: 402 | 403 | 404 | 409;
      readonly code: string;
      readonly reason?: string;
    };

/** A read only role shipped in code (T-20 section 4). An org copies it into a custom role. */
export interface RoleTemplate {
  /** `app.role` (`ledger.bookkeeper`). */
  readonly id: string;
  readonly app: App;
  readonly label: string;
  /** Today's role or switch the template stands for. */
  readonly today: string;
  /** A switch granted on top of a role, not a role by itself. */
  readonly addOn?: true;
  /** A role on one record (a Projects project member), held through the record, not the org. */
  readonly relation?: 'project';
  readonly permissions: readonly string[];
}
