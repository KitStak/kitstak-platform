/**
 * The shared role tables (drizzle/0022_core_roles.sql, PERMISSION_REGISTRY.md PR-2): which roles a person holds
 * in each app of an organization, and the organization's custom roles.
 *
 * Reads turn rows into `RoleAssignment`s for `authorize()` and deny by default: an unknown template, a template
 * held through a record (a Projects project role), a permission id that is not in the registry, or a permission of
 * another app (PR-5) is dropped, and a person who is not an active member of the organization holds nothing.
 * Field deny rules (PR-7) are kept whenever they are well formed for the role's app, since dropping one would
 * show a field.
 *
 * Writes refuse with `grantRefusal()` (F-110, PR-8, PR-9) before anything is written: you grant only what you
 * hold, lift only restrictions you do not carry, and only an app owner hands out or takes away an owner role. A
 * new custom role also carries the creator's own restrictions in that app, as WMS roles do today. Reach is checked
 * per permission (`permissionsNotReached`): each permission a write gives, adds to a role's holders or takes away
 * must come from one of the grantor's own assignments that grants it and covers every place the row covers, as
 * `authorize()` reads scopes. Every write runs in a transaction that first locks the grantor's own membership row
 * and refuses a grantor who is no longer an active member. The caller still checks that the grantor may manage
 * roles at all (`<app>.roles.*` through `authorize()`) and that the grantor's assignments were loaded for this
 * request.
 *
 * Every query is scoped to the organization, and every value is a parameter. Raw `sql` over a structural
 * executor (like `record-links.ts`), so any app's driver or transaction can call it. The rollout selects the role source per app.
 */
import { sql } from 'drizzle-orm';
import {
  appOf,
  authorize,
  unscopedAssignments,
  fieldDenies,
  getTemplate,
  grantRefusal,
  grantsHere,
  isFresh,
  homeApp,
  isPermission,
  type App,
  type Grantor,
  type GrantRefusal,
  type RoleAssignment,
  type RoleTemplate,
  type Scopes,
  type ScopeValue,
} from '@kitstak/permissions';
import { isUuid, isoTimestampOf, pgErrorOf, queryFirst, queryRows, type Executor } from './programs/executor';
import { isGlobalWmsAdmin } from './wms-access';
import { ROLE_APPS, type RoleApp, type StoredScopes } from './schema/core/roles';

export { ROLE_APPS, type RoleApp, type StoredScopes } from './schema/core/roles';
export type { Executor } from './programs/executor';

/** A field deny rule: `app.field` (`wms.carrier_cost`). */
export const FIELD_DENY_ID = /^[a-z]+\.[a-z0-9_]+$/;
/**
 * Write side caps on field deny rules. @kitstak/permissions has no list of known field restrictions yet (WMS keeps
 * its three in the app), so a write takes any well formed id of the role's app, up to these limits.
 */
export const FIELD_DENY_ID_MAX = 100;
export const ROLE_DENIES_MAX = 50;
const SCOPE_KIND = /^[a-z][a-z_]{0,39}$/;
export const ROLE_LABEL_MAX = 80;
export const SCOPE_KINDS_MAX = 10;
export const SCOPE_IDS_MAX = 500;
const SCOPE_ID_MAX = 200;
/** Read as `lower(btrim(m.role))`, like `access-control.ts` and `sign-in-block.ts` in @kitstak/auth. */
const DEACTIVATED = 'deactivated:%';
const CUSTOM_PREFIX = 'custom:';

export type RoleStoreErrorCode = 'INVALID' | 'NOT_FOUND' | 'TAKEN' | 'REFUSED' | 'BUSY';

/** Errors carry plain words people can read; `refusal` says which grant rule refused (REFUSED only). */
export class RoleStoreError extends Error {
  constructor(
    readonly code: RoleStoreErrorCode,
    message: string,
    readonly refusal?: GrantRefusal,
  ) {
    super(message);
    this.name = 'RoleStoreError';
  }
}

const REFUSAL_MESSAGES: Record<GrantRefusal['code'], string> = {
  token: 'Roles can only be changed when you are signed in, not with an API token.',
  owner_only: 'Only an owner can give or take away the owner role.',
  not_held: 'You can only give permissions you have yourself.',
  restriction_held: 'You cannot lift a restriction that applies to you.',
  sensitive_default: 'The default role cannot hold sensitive permissions.',
  sensitive_needs_owner_or_admin: 'Only an organization owner or admin can give sensitive permissions.',
  sensitive_needs_fresh_session: 'Sign in again to give sensitive permissions.',
};

function refuse(refusal: GrantRefusal): never {
  throw new RoleStoreError('REFUSED', REFUSAL_MESSAGES[refusal.code], refusal);
}

/* Pure parts. */

/** The app a role is stored under: its home app (Portal roles are Core roles), or null for an unknown app. */
export function roleAppOf(app: string): RoleApp | null {
  const home = homeApp(app as App);
  return (ROLE_APPS as readonly string[]).includes(home) ? (home as RoleApp) : null;
}

/** PR-5: the id belongs to the role's own app. */
function sameApp(id: string, app: RoleApp): boolean {
  return id.includes('.') && homeApp(appOf(id)) === app;
}

/** Registry permissions of the role's app, deduplicated and sorted. Everything else is dropped. */
export function grantsFor(app: RoleApp, ids: readonly unknown[]): string[] {
  return [...new Set(ids.filter((id): id is string => isPermission(id) && sameApp(id, app)))].sort();
}

/** Well formed field deny rules of the role's app, deduplicated and sorted. */
export function deniesFor(app: RoleApp, ids: readonly unknown[]): string[] {
  return [
    ...new Set(
      ids.filter((id): id is string => typeof id === 'string' && FIELD_DENY_ID.test(id) && sameApp(id, app)),
    ),
  ].sort();
}

/** The template an assignment may name in this app: known, of the app, and not held through a record. */
export function templateFor(app: RoleApp, id: string): RoleTemplate | null {
  const template = getTemplate(id);
  if (!template || template.relation || homeApp(template.app) !== app) return null;
  return template;
}

/** Owner templates make their holder the app's owner (PR-9: only an owner hands them out or takes them away). */
export function isOwnerTemplate(id: string): boolean {
  return id.endsWith('.owner');
}

function scopeValueOf(value: unknown): ScopeValue {
  if (value === 'all') return 'all';
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((v): v is string => typeof v === 'string' && v.length > 0))];
}

/**
 * Scopes as stored (jsonb) to the resolver's shape. Read defensively: a value that is neither `"all"` nor a list
 * of ids reads as none (PR-6, deny by default). An empty object is no scope at all.
 */
export function parseScopes(value: unknown): Scopes | undefined {
  let raw: unknown = value;
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      return undefined;
    }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<string, ScopeValue> = {};
  for (const [kind, v] of Object.entries(raw)) out[kind] = scopeValueOf(v);
  return Object.keys(out).length ? out : undefined;
}

/** Scopes to store, checked: kinds `site`, `facility`, ...; each value `all` or a list of ids. */
export function normalizeScopes(scopes: Scopes | undefined): StoredScopes {
  const out: StoredScopes = {};
  if (scopes === undefined) return out;
  if (!scopes || typeof scopes !== 'object' || Array.isArray(scopes))
    throw new RoleStoreError('INVALID', 'Those scopes are not valid.');
  const entries = Object.entries(scopes);
  if (entries.length > SCOPE_KINDS_MAX) throw new RoleStoreError('INVALID', 'Too many kinds of scope.');
  for (const [kind, value] of entries) {
    if (!SCOPE_KIND.test(kind)) throw new RoleStoreError('INVALID', 'That kind of scope is not valid.');
    if (value === 'all') {
      out[kind] = 'all';
      continue;
    }
    if (!Array.isArray(value)) throw new RoleStoreError('INVALID', 'A scope is "all" or a list.');
    if (value.length > SCOPE_IDS_MAX)
      throw new RoleStoreError('INVALID', 'That scope lists too many places.');
    const ids = new Set<string>();
    for (const id of value as readonly unknown[]) {
      if (typeof id !== 'string' || id.length === 0 || id.length > SCOPE_ID_MAX)
        throw new RoleStoreError('INVALID', 'A scope lists a place that is not valid.');
      ids.add(id);
    }
    out[kind] = [...ids];
  }
  return out;
}

/** The assignment a template row grants, or null when the row is not one this app may hold. */
export function templateAssignment(app: RoleApp, id: string, scopes?: Scopes): RoleAssignment | null {
  const template = templateFor(app, id);
  if (!template) return null;
  return {
    app,
    role: template.id,
    permissions: grantsFor(app, template.permissions),
    ...(scopes ? { scopes } : {}),
  };
}

/** The assignment a custom role row grants: its grants and denies, filtered to its app. */
export function customAssignment(
  app: RoleApp,
  roleId: string,
  rows: readonly { readonly permission: string; readonly effect: string }[],
  scopes?: Scopes,
): RoleAssignment {
  const denies = deniesFor(
    app,
    rows.filter((r) => r.effect === 'deny').map((r) => r.permission),
  );
  return {
    app,
    role: CUSTOM_PREFIX + roleId,
    permissions: grantsFor(
      app,
      rows.filter((r) => r.effect === 'grant').map((r) => r.permission),
    ),
    ...(denies.length ? { denies } : {}),
    ...(scopes ? { scopes } : {}),
  };
}

function jsonOf(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function permissionRowsOf(value: unknown): { permission: string; effect: string }[] {
  const parsed = jsonOf(value);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(
    (r): r is { permission: string; effect: string } =>
      !!r &&
      typeof r === 'object' &&
      typeof (r as { permission?: unknown }).permission === 'string' &&
      typeof (r as { effect?: unknown }).effect === 'string',
  );
}

/* Reads. */

export interface LoadAssignmentsInput {
  readonly orgId: string;
  readonly userId: string;
  /** Only this app's assignments (Portal reads as Core). All apps when left out. */
  readonly app?: App;
}

const ALL_MEMBERS = Symbol('all-active-members');

interface RawAssignment {
  user_id: string;
  id: string;
  app: string;
  template: string | null;
  role_id: string | null;
  scopes: unknown;
  permissions: unknown;
}

async function assignmentRows(
  db: Pick<Executor, 'execute'>,
  orgId: string,
  userId: string | typeof ALL_MEMBERS,
  app: RoleApp | null,
  activeOnly: boolean,
): Promise<RawAssignment[]> {
  // Installed role rows are inert until PR-4 marks the tenant ready. Guard single,
  // batch and cross-app reads alike, including callers subject to table RLS.
  const requireMarker =
    activeOnly &&
    process.env.NODE_ENV === 'production' &&
    (app === null ? !!process.env.KITSTAK_CORE_ROLE_APPS?.trim() : usesCoreRoles(app));
  return queryRows<RawAssignment>(
    db,
    sql`SELECT mr.id::text AS id, mr.user_id::text AS user_id, mr.app, mr.template, mr.role_id::text AS role_id, mr.scopes,
               CASE WHEN mr.role_id IS NULL THEN NULL ELSE (
                 SELECT coalesce(json_agg(json_build_object('permission', rp.permission, 'effect', rp.effect)
                                          ORDER BY rp.permission), '[]'::json)
                   FROM core.role_permissions rp
                   JOIN core.roles r ON r.id = rp.role_id
                  WHERE rp.role_id = mr.role_id AND r.org_id = mr.org_id AND r.app = mr.app
               ) END AS permissions
          FROM core.member_roles mr
         WHERE mr.org_id = CAST(${orgId} AS uuid)
           ${requireMarker ? sql`AND core.role_enabled(mr.org_id,mr.app)` : sql``}
           ${userId === ALL_MEMBERS ? sql`` : sql`AND mr.user_id = CAST(${userId} AS uuid)`}
           ${app === null ? sql`` : sql`AND mr.app = ${app}`}
           ${
             activeOnly
               ? sql`AND EXISTS (
                   SELECT 1 FROM core.member m
                    WHERE m.organization_id = mr.org_id AND m.user_id = mr.user_id
                      AND lower(btrim(m.role)) NOT LIKE ${DEACTIVATED}
                      AND lower(m.role) !~ '(^|,)[[:space:]]*deactivated:'
                 )`
               : sql``
           }
         ORDER BY mr.app, mr.created_at, mr.id`,
  );
}

/** Rows to assignments, dropping every row this app may not hold (deny by default). Keyed by row id. */
function assignmentsOf(rows: readonly RawAssignment[]): Map<string, RoleAssignment> {
  const out = new Map<string, RoleAssignment>();
  for (const row of rows) {
    const rowApp = roleAppOf(row.app);
    if (!rowApp) continue;
    const scopes = parseScopes(row.scopes);
    if (row.template !== null) {
      const assignment = templateAssignment(rowApp, row.template, scopes);
      if (assignment) out.set(row.id, assignment);
    } else if (row.role_id !== null) {
      out.set(row.id, customAssignment(rowApp, row.role_id, permissionRowsOf(row.permissions), scopes));
    }
  }
  // A switch only applies with its own qualifying role. A switch left behind by
  // a removal is visible for cleanup but contributes no permission, even on batch reads.
  const bookkeepers = new Set(
    rows.filter((r) => out.get(r.id)?.role === 'ledger.bookkeeper').map((r) => r.user_id),
  );
  const pulseMembers = new Set(
    rows
      .filter((r) => {
        const a = out.get(r.id);
        return (
          a?.app === 'pulse' &&
          a.permissions.length > 0 &&
          getTemplate(a.role)?.addOn === undefined &&
          !a.role.startsWith('custom:')
        );
      })
      .map((r) => r.user_id),
  );
  for (const row of rows) {
    const grant = out.get(row.id);
    if (
      grant &&
      ((grant.role === 'ledger.approves_bills' && !bookkeepers.has(row.user_id)) ||
        (grant.role === 'pulse.sees_money' && !pulseMembers.has(row.user_id)))
    )
      out.set(row.id, { ...grant, permissions: [] });
  }
  return out;
}

/**
 * Every role the person holds in the organization (or in one app of it), as `authorize()` reads them. Empty for a
 * person who is not an active member. Never returns a permission of another app than the assignment's own.
 */
export async function loadAssignments(
  db: Pick<Executor, 'execute'>,
  input: LoadAssignmentsInput,
): Promise<RoleAssignment[]> {
  if (!isUuid(input.orgId) || !isUuid(input.userId)) return [];
  const app = input.app === undefined ? null : roleAppOf(input.app);
  if (input.app !== undefined && app === null) return [];
  return [...assignmentsOf(await assignmentRows(db, input.orgId, input.userId, app, true)).values()];
}

/**
 * Run inside the WMS status-change transaction. Lock the member before reading
 * active grants so that assignRole's FOR SHARE cannot race a local deactivation.
 */
export async function lockAndCheckWmsAdmin(
  tx: Pick<Executor, 'execute'>,
  orgId: string,
  userId: string,
): Promise<boolean> {
  await tx.execute(sql`SELECT id FROM core.member
      WHERE organization_id=${orgId}::uuid AND user_id=${userId}::uuid FOR UPDATE`);
  const grants = await loadAssignments(tx, { orgId, userId, app: 'wms' });
  return grants.some(isGlobalWmsAdmin);
}

export interface CustomRole {
  readonly id: string;
  readonly orgId: string;
  readonly app: RoleApp;
  readonly label: string;
  readonly basedOn: string | null;
  readonly permissions: readonly string[];
  readonly denies: readonly string[];
  readonly createdBy: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

interface RawRole {
  id: string;
  org_id: string;
  app: string;
  label: string;
  based_on: string | null;
  created_by: string | null;
  created_at: unknown;
  updated_at: unknown;
  permissions: unknown;
}

const ROLE_COLUMNS = sql`r.id::text AS id, r.org_id::text AS org_id, r.app, r.label, r.based_on,
  r.created_by::text AS created_by, r.created_at, r.updated_at,
  (SELECT coalesce(json_agg(json_build_object('permission', rp.permission, 'effect', rp.effect)
                            ORDER BY rp.permission), '[]'::json)
     FROM core.role_permissions rp WHERE rp.role_id = r.id) AS permissions`;

function toRole(raw: RawRole): CustomRole {
  const app = roleAppOf(raw.app) ?? 'core';
  const rows = permissionRowsOf(raw.permissions);
  return {
    id: raw.id,
    orgId: raw.org_id,
    app,
    label: raw.label,
    basedOn: raw.based_on,
    permissions: grantsFor(
      app,
      rows.filter((r) => r.effect === 'grant').map((r) => r.permission),
    ),
    denies: deniesFor(
      app,
      rows.filter((r) => r.effect === 'deny').map((r) => r.permission),
    ),
    createdBy: raw.created_by,
    createdAt: isoTimestampOf(raw.created_at) ?? '',
    updatedAt: isoTimestampOf(raw.updated_at) ?? '',
  };
}

/** One custom role of the organization, or null. */
export async function getCustomRole(db: Executor, orgId: string, roleId: string): Promise<CustomRole | null> {
  if (!isUuid(orgId) || !isUuid(roleId)) return null;
  const row = await queryFirst<RawRole>(
    db,
    sql`SELECT ${ROLE_COLUMNS} FROM core.roles r
         WHERE r.org_id = CAST(${orgId} AS uuid) AND r.id = CAST(${roleId} AS uuid)`,
  );
  return row ? toRole(row) : null;
}

/* Writes. */

function assertGrantorOrg(grantor: Grantor, orgId: string): void {
  if (!isUuid(orgId)) throw new RoleStoreError('INVALID', 'That organization is not valid.');
  // A grantor of another organization finds nothing here (step 2 of section 5.1).
  if (grantor.principal.orgId !== orgId) throw new RoleStoreError('NOT_FOUND', 'That role was not found.');
}

function appOrInvalid(app: string): RoleApp {
  const roleApp = roleAppOf(app);
  if (!roleApp) throw new RoleStoreError('INVALID', 'That app does not have roles.');
  return roleApp;
}

function checkedGrants(app: RoleApp, ids: readonly string[]): string[] {
  const bad = ids.filter((id) => !isPermission(id) || !sameApp(id, app));
  if (bad.length) throw new RoleStoreError('INVALID', 'Some permissions are not part of this app.');
  return grantsFor(app, ids);
}

/** Denies to write: well formed, of the role's app, short, and at most `ROLE_DENIES_MAX` of them. */
function checkedDenies(app: RoleApp, ids: readonly string[]): string[] {
  if (!Array.isArray(ids)) throw new RoleStoreError('INVALID', 'Some restrictions are not part of this app.');
  const bad = ids.filter(
    (id) =>
      typeof id !== 'string' || id.length > FIELD_DENY_ID_MAX || !FIELD_DENY_ID.test(id) || !sameApp(id, app),
  );
  if (bad.length) throw new RoleStoreError('INVALID', 'Some restrictions are not part of this app.');
  const denies = deniesFor(app, ids);
  if (denies.length > ROLE_DENIES_MAX)
    throw new RoleStoreError('INVALID', `A role can carry at most ${ROLE_DENIES_MAX} restrictions.`);
  return denies;
}

function checkedLabel(label: string): string {
  const trimmed = typeof label === 'string' ? label.trim() : '';
  if (trimmed.length < 1 || trimmed.length > ROLE_LABEL_MAX)
    throw new RoleStoreError('INVALID', `A role name is 1 to ${ROLE_LABEL_MAX} characters.`);
  return trimmed;
}

function mapWriteError(error: unknown, taken: string): never {
  if (error instanceof RoleStoreError) throw error;
  const pg = pgErrorOf(error);
  if (pg?.code === '23505') throw new RoleStoreError('TAKEN', taken);
  if (pg?.code === '23503') throw new RoleStoreError('NOT_FOUND', 'That person or role was not found.');
  if (pg?.code === '23514' && pg.constraint === 'active_product_owner')
    throw new RoleStoreError('REFUSED', 'Keep at least one active administrator for this app.');
  if (pg?.code === '23514' || pg?.code === '22P02')
    throw new RoleStoreError('INVALID', 'That role is not valid.');
  if (pg?.code === '40P01' || pg?.code === '40001')
    throw new RoleStoreError('BUSY', 'Someone else changed these roles at the same time. Try again.');
  throw error;
}

/**
 * Whether the person is an active member, locking their membership row (FOR SHARE) until the transaction ends. Call
 * it inside the write transaction: a concurrent removal from the organization then waits for this write, so its
 * cleanup trigger sees the row written here, and a concurrent deactivation waits too. If the removal or the
 * deactivation came first, the locked read no longer finds an active row.
 */
async function lockActiveMember(tx: Executor, orgId: string, userId: string): Promise<boolean> {
  const row = await queryFirst<{ ok: boolean }>(
    tx,
    sql`SELECT true AS ok FROM core.member m
         WHERE m.organization_id = CAST(${orgId} AS uuid) AND m.user_id = CAST(${userId} AS uuid)
           AND lower(btrim(m.role)) NOT LIKE ${DEACTIVATED}
                      AND lower(m.role) !~ '(^|,)[[:space:]]*deactivated:'
         LIMIT 1
         FOR SHARE OF m`,
  );
  return row?.ok === true;
}

/**
 * The first step of every write transaction: the grantor is still an active member of the organization, and stays
 * one until the write commits. The grantor's assignments still come from the caller's snapshot for this request
 * (`Grantor.principal`): apps do not store their roles in these tables yet, so there is nothing here to reload them
 * from. Locking the grantor first in every write also keeps the lock order the same across writes.
 */
async function lockActiveGrantor(tx: Executor, grantor: Grantor, orgId: string): Promise<void> {
  const userId = grantor.principal.userId;
  if (!isUuid(userId) || !(await lockActiveMember(tx, orgId, userId)))
    throw new RoleStoreError('REFUSED', 'You are no longer an active member of this organization.');
}

async function writePermissionRows(
  tx: Executor,
  roleId: string,
  grants: readonly string[],
  denies: readonly string[],
): Promise<void> {
  const rows = [
    ...grants.map((p) => sql`(CAST(${roleId} AS uuid), ${p}, 'grant')`),
    ...denies.map((d) => sql`(CAST(${roleId} AS uuid), ${d}, 'deny')`),
  ];
  if (rows.length === 0) return;
  await tx.execute(
    sql`INSERT INTO core.role_permissions (role_id, permission, effect) VALUES ${sql.join(rows, sql`, `)}`,
  );
}

export interface CreateCustomRoleInput {
  readonly orgId: string;
  readonly app: App;
  readonly label: string;
  /** The template the role starts from, if any. Its permissions are not copied: pass them in `permissions`. */
  readonly basedOn?: string | null;
  readonly permissions: readonly string[];
  /** Field deny rules (PR-7). The grantor's own restrictions in the app are always added. */
  readonly denies?: readonly string[];
  readonly grantor: Grantor;
}

/** Makes a custom role, refused unless the grantor holds every permission it grants. */
export async function createCustomRole(db: Executor, input: CreateCustomRoleInput): Promise<CustomRole> {
  assertGrantorOrg(input.grantor, input.orgId);
  const app = appOrInvalid(input.app);
  const label = checkedLabel(input.label);
  const basedOn = input.basedOn ?? null;
  if (basedOn !== null && !templateFor(app, basedOn))
    throw new RoleStoreError('INVALID', 'That role template is not part of this app.');
  const grants = checkedGrants(app, input.permissions);
  // The creator's own restrictions are added, and the whole set is checked (caps included), so a role is never
  // saved that the same denies would be refused for on an edit.
  const denies = checkedDenies(app, [...(input.denies ?? []), ...fieldDenies(input.grantor.principal, app)]);
  const refusal = grantRefusal(input.grantor, { app, permissions: grants, denies });
  if (refusal) refuse(refusal);
  const createdBy = isUuid(input.grantor.principal.userId) ? input.grantor.principal.userId : null;
  try {
    return await db.transaction(async (tx) => {
      await lockActiveGrantor(tx, input.grantor, input.orgId);
      const row = await queryFirst<{ id: string }>(
        tx,
        sql`INSERT INTO core.roles (org_id, app, label, based_on, created_by)
            VALUES (CAST(${input.orgId} AS uuid), ${app}, ${label}, ${basedOn}, CAST(${createdBy} AS uuid))
            RETURNING id::text AS id`,
      );
      if (!row) throw new RoleStoreError('INVALID', 'The role could not be saved.');
      await writePermissionRows(tx, row.id, grants, denies);
      const role = await getCustomRole(tx, input.orgId, row.id);
      if (!role) throw new RoleStoreError('INVALID', 'The role could not be saved.');
      return role;
    });
  } catch (error) {
    mapWriteError(error, 'A role with that name already exists in this app.');
  }
}

export interface SetRolePermissionsInput {
  readonly orgId: string;
  readonly roleId: string;
  readonly permissions: readonly string[];
  /** The role's field deny rules after the change. Left out: unchanged. */
  readonly denies?: readonly string[];
  readonly grantor: Grantor;
}

/**
 * Replaces what a custom role holds. Refused when the role would gain a permission the grantor does not hold, or
 * lose a restriction that applies to the grantor (F-110: the same rule covers editing your own role). A permission
 * the role gains or loses changes what every holder has at the holder's own scopes, so unless the grantor is the
 * app's owner each one must be reached at the scopes of every assignment of the role (`permissionsNotReached`), the
 * same rule as giving or taking away the role itself.
 */
export async function setRolePermissions(db: Executor, input: SetRolePermissionsInput): Promise<CustomRole> {
  assertGrantorOrg(input.grantor, input.orgId);
  if (!isUuid(input.roleId)) throw new RoleStoreError('NOT_FOUND', 'That role was not found.');
  try {
    return await db.transaction(async (tx) => {
      await lockActiveGrantor(tx, input.grantor, input.orgId);
      const locked = await queryFirst<{ app: string }>(
        tx,
        sql`SELECT r.app FROM core.roles r
             WHERE r.org_id = CAST(${input.orgId} AS uuid) AND r.id = CAST(${input.roleId} AS uuid)
             FOR UPDATE`,
      );
      const current = locked ? await getCustomRole(tx, input.orgId, input.roleId) : null;
      if (!current) throw new RoleStoreError('NOT_FOUND', 'That role was not found.');
      const app = current.app;
      const grants = checkedGrants(app, input.permissions);
      const denies = input.denies === undefined ? [...current.denies] : checkedDenies(app, input.denies);
      const held = new Set(current.permissions);
      const gained = grants.filter((p) => !held.has(p));
      const granted = new Set(grants);
      const lost = current.permissions.filter((p) => !granted.has(p));
      const changed = [...gained, ...lost];
      const kept = new Set(denies);
      const lifted = current.denies.filter((d) => !kept.has(d));
      const refusal = grantRefusal(input.grantor, { app, permissions: gained, denies, liftsDenies: lifted });
      if (refusal) refuse(refusal);
      if (changed.length && !input.grantor.appOwner) {
        // The role row is locked FOR UPDATE above, so no new holder can be assigned until this commits
        // (assignRole takes it FOR SHARE), and this read sees every holder, deactivated ones included.
        const holders = await queryRows<{ scopes: unknown }>(
          tx,
          sql`SELECT mr.scopes FROM core.member_roles mr
               WHERE mr.org_id = CAST(${input.orgId} AS uuid) AND mr.role_id = CAST(${input.roleId} AS uuid)`,
        );
        const notReached = new Set(
          holders.flatMap((h) =>
            permissionsNotReached(input.grantor, app, changed, parseScopes(h.scopes) ?? {}),
          ),
        );
        if (notReached.size)
          throw new RoleStoreError(
            'REFUSED',
            'You can only change permissions of a role where you have them yourself, for everyone who holds it.',
          );
      }
      await tx.execute(sql`DELETE FROM core.role_permissions WHERE role_id = CAST(${input.roleId} AS uuid)`);
      await writePermissionRows(tx, input.roleId, grants, denies);
      await tx.execute(
        sql`UPDATE core.roles SET updated_at = now()
             WHERE org_id = CAST(${input.orgId} AS uuid) AND id = CAST(${input.roleId} AS uuid)`,
      );
      const role = await getCustomRole(tx, input.orgId, input.roleId);
      if (!role) throw new RoleStoreError('NOT_FOUND', 'That role was not found.');
      return role;
    });
  } catch (error) {
    mapWriteError(error, 'That role already holds those permissions.');
  }
}

export interface MemberRoleRow {
  readonly id: string;
  readonly orgId: string;
  readonly userId: string;
  readonly app: RoleApp;
  readonly template: string | null;
  readonly roleId: string | null;
  readonly scopes: StoredScopes;
  readonly grantedBy: string | null;
  readonly createdAt: string;
}

interface RawMemberRole {
  id: string;
  org_id: string;
  user_id: string;
  app: string;
  template: string | null;
  role_id: string | null;
  scopes: unknown;
  granted_by: string | null;
  created_at: unknown;
}

const MEMBER_ROLE_COLUMNS = sql`id::text AS id, org_id::text AS org_id, user_id::text AS user_id, app, template,
  role_id::text AS role_id, scopes, granted_by::text AS granted_by, created_at`;

function toMemberRole(raw: RawMemberRole): MemberRoleRow {
  const parsed = jsonOf(raw.scopes);
  return {
    id: raw.id,
    orgId: raw.org_id,
    userId: raw.user_id,
    app: roleAppOf(raw.app) ?? 'core',
    template: raw.template,
    roleId: raw.role_id,
    scopes: parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as StoredScopes) : {},
    grantedBy: raw.granted_by,
    createdAt: isoTimestampOf(raw.created_at) ?? '',
  };
}

/**
 * Whether a held scope value covers every place a wanted one covers, read the way `covers()` in @kitstak/permissions
 * reads them: `all` covers every place (and a record with no place of that kind), a list covers its ids, and a kind
 * not named covers nothing. A wanted empty list covers nothing, so anything covers it.
 */
function scopeValueCovered(held: ScopeValue | undefined, wanted: ScopeValue): boolean {
  if (wanted !== 'all' && wanted.length === 0) return true;
  if (held === 'all') return true;
  if (wanted === 'all' || !Array.isArray(held)) return false;
  return wanted.every((id) => held.includes(id));
}

/** Whether one assignment covers every kind of `scopes`, each kind on its own value (no adding up across rows). */
export function assignmentCovers(assignment: RoleAssignment, scopes: Scopes): boolean {
  const own = assignment.scopes ?? {};
  return Object.entries(scopes).every(([kind, wanted]) =>
    scopeValueCovered(Object.hasOwn(own, kind) ? own[kind] : undefined, wanted),
  );
}

/**
 * The permissions of `permissions` the grantor does not reach at `scopes` in the app: a grantor gives a permission
 * only where they hold it themselves. Each permission needs ONE of the grantor's assignments in the app that grants
 * it (`grantsHere`, as `authorize()` reads it) and covers every kind of `scopes` (`assignmentCovers`). Scopes are
 * never added up across assignments, and kinds are never checked apart from the permission: a manager at one
 * warehouse who is a viewer at every warehouse reaches the manager permissions at that one warehouse only. An app
 * owner reaches the whole app.
 */
export function permissionsNotReached(
  grantor: Grantor,
  app: RoleApp,
  permissions: readonly string[],
  scopes: Scopes,
): string[] {
  if (grantor.appOwner) return [];
  const own = grantor.principal.assignments.filter((a) => homeApp(a.app) === app);
  return [...new Set(permissions)].filter(
    (permission) => !own.some((a) => grantsHere(a, permission) && assignmentCovers(a, scopes)),
  );
}

export interface AssignRoleInput {
  readonly orgId: string;
  readonly userId: string;
  readonly app: App;
  /** A template id (`ledger.bookkeeper`). Give exactly one of `template` and `roleId`. */
  readonly template?: string;
  /** A custom role of the organization in the same app. */
  readonly roleId?: string;
  /** Where it applies (PR-6). Left out: `{}`. */
  readonly scopes?: Scopes;
  readonly grantor: Grantor;
}

/**
 * Gives a member one role in one app. Refused unless the grantor holds every permission the role grants, and holds
 * each one on a single assignment that covers the scopes given (`permissionsNotReached`).
 */
export async function assignRole(db: Executor, input: AssignRoleInput): Promise<MemberRoleRow> {
  assertGrantorOrg(input.grantor, input.orgId);
  if (!isUuid(input.userId)) throw new RoleStoreError('NOT_FOUND', 'That person was not found.');
  const app = appOrInvalid(input.app);
  const hasTemplate = typeof input.template === 'string';
  const hasRole = typeof input.roleId === 'string';
  if (hasTemplate === hasRole) throw new RoleStoreError('INVALID', 'Pick one role.');
  const scopes = normalizeScopes(input.scopes);
  try {
    return await db.transaction(async (tx) => {
      await lockActiveGrantor(tx, input.grantor, input.orgId);
      let permissions: readonly string[];
      let denies: readonly string[] = [];
      let makesOwner = false;
      if (hasTemplate) {
        const template = templateFor(app, input.template!);
        if (!template) throw new RoleStoreError('INVALID', 'That role template is not part of this app.');
        permissions = grantsFor(app, template.permissions);
        makesOwner = isOwnerTemplate(template.id);
      } else {
        if (!isUuid(input.roleId)) throw new RoleStoreError('NOT_FOUND', 'That role was not found.');
        const locked = await queryFirst<{ app: string }>(
          tx,
          sql`SELECT r.app FROM core.roles r
               WHERE r.org_id = CAST(${input.orgId} AS uuid) AND r.id = CAST(${input.roleId} AS uuid)
               FOR SHARE`,
        );
        const role = locked ? await getCustomRole(tx, input.orgId, input.roleId!) : null;
        if (!role || role.app !== app) throw new RoleStoreError('NOT_FOUND', 'That role was not found.');
        permissions = role.permissions;
        denies = role.denies;
      }
      if (!(await lockActiveMember(tx, input.orgId, input.userId)))
        throw new RoleStoreError('NOT_FOUND', 'That person was not found.');
      const refusal = grantRefusal(input.grantor, { app, permissions, denies, makesOwner });
      if (refusal) refuse(refusal);
      if (permissionsNotReached(input.grantor, app, permissions, scopes).length)
        throw new RoleStoreError('REFUSED', 'You can only give a role where you have access yourself.');
      const grantedBy = isUuid(input.grantor.principal.userId) ? input.grantor.principal.userId : null;
      const row = await queryFirst<RawMemberRole>(
        tx,
        sql`INSERT INTO core.member_roles (org_id, user_id, app, template, role_id, scopes, granted_by)
            VALUES (CAST(${input.orgId} AS uuid), CAST(${input.userId} AS uuid), ${app},
                    ${hasTemplate ? input.template! : null}, CAST(${hasRole ? input.roleId! : null} AS uuid),
                    CAST(${JSON.stringify(scopes)} AS jsonb), CAST(${grantedBy} AS uuid))
            RETURNING ${MEMBER_ROLE_COLUMNS}`,
      );
      if (!row) throw new RoleStoreError('INVALID', 'The role could not be saved.');
      return toMemberRole(row);
    });
  } catch (error) {
    mapWriteError(error, 'That person already has this role.');
  }
}

export interface RemoveRoleInput {
  readonly orgId: string;
  /** The assignment (`MemberRoleRow.id`). */
  readonly id: string;
  readonly grantor: Grantor;
}

/**
 * Takes one role away from a member. Refused when the person would lose a restriction that applies to the grantor,
 * when the role is an owner role and the grantor is not the app's owner, or when the grantor does not reach the
 * assignment: each of its permissions held on one of the grantor's own assignments that covers its scopes
 * (`permissionsNotReached`). True when a row was removed.
 */
export async function removeRole(db: Executor, input: RemoveRoleInput): Promise<boolean> {
  assertGrantorOrg(input.grantor, input.orgId);
  if (!isUuid(input.id)) return false;
  try {
    return await db.transaction(async (tx) => {
      await lockActiveGrantor(tx, input.grantor, input.orgId);
      const found = await queryFirst<{ user_id: string; app: string }>(
        tx,
        sql`SELECT user_id::text AS user_id, app FROM core.member_roles
             WHERE org_id = CAST(${input.orgId} AS uuid) AND id = CAST(${input.id} AS uuid)`,
      );
      if (!found) return false;
      const app = roleAppOf(found.app);
      if (!app) return false;
      // Take the editor lock before reading dependent grants. Row locks alone miss an
      // approval switch inserted while this transaction waits on the bookkeeper row.
      if (app === 'ledger') await lockAppEditor(tx, app, input.orgId);
      // Lock every row of the person in the app, the target among them, in one statement in id order, so two
      // removals take the locks in the same order and cannot each think a restriction stays.
      const locked = await queryRows<RawMemberRole>(
        tx,
        sql`SELECT ${MEMBER_ROLE_COLUMNS} FROM core.member_roles
             WHERE org_id = CAST(${input.orgId} AS uuid) AND user_id = CAST(${found.user_id} AS uuid)
               AND app = ${app}
             ORDER BY id
             FOR UPDATE`,
      );
      const target = locked.find((row) => row.id === input.id);
      if (!target) return false;
      // Whether or not the person is active now: a restriction lost while deactivated is lost on return too.
      const held = assignmentsOf(await assignmentRows(tx, input.orgId, target.user_id, app, false));
      const removed = held.get(target.id);
      const stillDenied = new Set(
        [...held.entries()].filter(([id]) => id !== target.id).flatMap(([, a]) => a.denies ?? []),
      );
      const lifted = (removed?.denies ?? []).filter((d) => !stillDenied.has(d));
      const makesOwner = target.template !== null && isOwnerTemplate(target.template);
      const refusal = grantRefusal(input.grantor, { app, permissions: [], liftsDenies: lifted, makesOwner });
      if (refusal) refuse(refusal);
      // A row the reader drops (a template no longer shipped, a record role, another app) has nothing to check
      // reach against, so only the app's owner may take it away.
      if (!removed && !input.grantor.appOwner)
        throw new RoleStoreError('REFUSED', 'You can only take away a role where you have access yourself.');
      if (permissionsNotReached(input.grantor, app, removed?.permissions ?? [], removed?.scopes ?? {}).length)
        throw new RoleStoreError('REFUSED', 'You can only take away a role where you have access yourself.');
      // WMS has an admin template instead of an owner template. Only count active
      // members with a global grant. The database trigger also covers concurrent
      // departures and direct edits, including changes to the assignment's scopes.
      if (removed && isGlobalWmsAdmin(removed)) {
        const active = await queryFirst<{ replacement: boolean }>(
          tx,
          sql`SELECT core.has_other_wms_admin(m.organization_id, m.user_id) AS replacement
              FROM core.member m
              WHERE m.organization_id = ${input.orgId}::uuid AND m.user_id = ${target.user_id}::uuid
                AND m.role !~* '(^|,)[[:space:]]*deactivated:'
                AND core.role_enabled(m.organization_id, 'wms')`,
        );
        if (active && !active.replacement)
          throw new RoleStoreError('REFUSED', 'Keep at least one active warehouse administrator.');
      }
      // The two switches depend on a base role. Delete them in this transaction,
      // preventing a later promotion from silently reviving a revoked permission.
      const isPulseBase = (id: string | null) => {
        const template = id ? getTemplate(id) : undefined;
        return template?.app === 'pulse' && !template.addOn;
      };
      const dependent =
        target.template === 'ledger.bookkeeper'
          ? 'ledger.approves_bills'
          : isPulseBase(target.template) && !locked.some((r) => r.id !== target.id && isPulseBase(r.template))
            ? 'pulse.sees_money'
            : null;
      if (dependent) {
        for (const row of locked.filter((r) => r.template === dependent)) {
          const addon = held.get(row.id);
          if (
            !addon ||
            permissionsNotReached(input.grantor, app, addon.permissions, addon.scopes ?? {}).length
          )
            throw new RoleStoreError('REFUSED', 'You cannot revoke the attached permission.');
          await tx.execute(sql`DELETE FROM core.member_roles
            WHERE org_id = ${input.orgId}::uuid AND id = ${row.id}::uuid`);
        }
      }
      const rows = await queryRows<{ id: string }>(
        tx,
        sql`DELETE FROM core.member_roles
             WHERE org_id = CAST(${input.orgId} AS uuid) AND id = CAST(${input.id} AS uuid)
             RETURNING id::text AS id`,
      );
      return rows.length > 0;
    });
  } catch (error) {
    mapWriteError(error, 'That role was changed at the same time. Try again.');
  }
}

/** Every assignment row of the organization for one person, as stored (for a role editor). */
export async function listMemberRoles(db: Executor, orgId: string, userId: string): Promise<MemberRoleRow[]> {
  if (!isUuid(orgId) || !isUuid(userId)) return [];
  const rows = await queryRows<RawMemberRole>(
    db,
    sql`SELECT ${MEMBER_ROLE_COLUMNS} FROM core.member_roles
         WHERE org_id = CAST(${orgId} AS uuid) AND user_id = CAST(${userId} AS uuid)
         ORDER BY app, created_at, id`,
  );
  return rows.map(toMemberRole);
}

/**
 * Roll out an app only after its guard policies and reviewed backfill are installed.
 * Never switch sources by looking for a row: revoking the last grant must revoke access.
 */
export function usesCoreRoles(app: App): boolean {
  const enabled = (process.env.KITSTAK_CORE_ROLE_APPS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (enabled.some((name) => !roleAppOf(name))) throw new Error('Invalid KITSTAK_CORE_ROLE_APPS');
  return enabled.some((name) => roleAppOf(name) === homeApp(app));
}

export async function resolveAppAssignments(
  db: Pick<Executor, 'execute'>,
  input: LoadAssignmentsInput & { readonly app: App },
  fallback: readonly RoleAssignment[],
): Promise<readonly RoleAssignment[]> {
  return usesCoreRoles(input.app)
    ? loadAssignments(db, input)
    : fallback.filter((a) => homeApp(a.app) === homeApp(input.app));
}

export { unscopedAssignments, holds, fieldDenies } from '@kitstak/permissions/effective';
/** The common rule for sensitive permissions (AZ-22), for apps that reach the registry through this module. */
export {
  defaultRoleRefusal,
  grantorStanding,
  isFresh,
  refusalMessage,
  sensitiveGrantRefusal,
  type SensitiveGrantor,
} from '@kitstak/permissions/sensitive';
export type { RoleAssignment } from '@kitstak/permissions/types';

/** Resolve the app-independent organization grants once for a single server request. */
export async function coreAccess(
  db: Pick<Executor, 'execute'>,
  orgId: string,
  userId: string,
  roles: readonly string[],
) {
  const legacy = roles.flatMap((role) => templateAssignment('core', 'core.' + role) ?? []);
  const assignments = roles.length
    ? unscopedAssignments(await resolveAppAssignments(db, { app: 'core', orgId, userId }, legacy))
    : [];
  const principal = { kind: 'session', orgId, userId, assignments } as const;
  const hasTemplate = (role: string) =>
    assignments.some((a) => a.role === 'core.' + role && a.permissions.length > 0);
  return {
    assignments,
    can: (permission: string) => authorize(principal, permission, { orgId }, { entitlements: {} }).allow,
    hasTemplate,
    canDelegate: (role: string, signedInAt: Date | string | null) => {
      const template = templateFor('core', 'core.' + role);
      if (!template) return false;
      const grantor = {
        principal,
        appOwner: hasTemplate('owner'),
        orgOwnerOrAdmin: hasTemplate('owner') || hasTemplate('admin'),
        freshSession: isFresh(signedInAt),
      };
      return !grantRefusal(grantor, {
        app: 'core',
        permissions: template.permissions,
        makesOwner: role === 'owner',
      });
    },
  };
}

/** Batch equivalent of loadAssignments for the people directory and scheduled role notifications. */
export async function assignmentsByMember(
  db: Pick<Executor, 'execute'>,
  orgId: string,
  app: RoleApp,
): Promise<Map<string, RoleAssignment[]>> {
  const members = new Map<string, RoleAssignment[]>();
  if (!isUuid(orgId) || !ROLE_APPS.includes(app)) return members;
  const rows = await assignmentRows(db, orgId, ALL_MEMBERS, app, true);
  const grants = assignmentsOf(rows);
  for (const row of rows) {
    const grant = grants.get(row.id);
    if (!grant) continue;
    const current = members.get(row.user_id) ?? [];
    current.push(grant);
    members.set(row.user_id, current);
  }
  return members;
}

type EditorApp = 'crew' | 'pulse' | 'ledger';
export interface RoleEditorActor {
  readonly orgId: string;
  readonly userId: string;
  readonly actorKind: string;
  readonly signedInAt?: Date | string | null;
}

async function lockAppEditor(tx: Pick<Executor, 'execute'>, app: EditorApp, orgId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'app-roles:' + app + ':' + orgId}))`);
}

/**
 * For the single-role editors only, inside the transaction which writes their audit and
 * legacy mirror. The editor must never silently replace a multi-role or custom grant.
 * The same app-specific list is enforced by each guard role's INSERT and DELETE policy.
 */
export async function replaceAppTemplate(
  tx: Pick<Executor, 'execute'>,
  actor: RoleEditorActor,
  app: EditorApp,
  userId: string,
  role: string,
  options: {
    siteIds?: readonly string[] | null;
    seesMoney?: boolean;
    canApproveBills?: boolean;
    addOnOnly?: boolean;
  } = {},
): Promise<void> {
  if (!usesCoreRoles(app)) return;
  const { orgId } = actor;
  if (actor.actorKind !== 'user' || !isFresh(actor.signedInAt)) {
    refuse({ code: 'sensitive_needs_fresh_session', permissions: [app + '.roles.manage'] });
  }
  if (![orgId, userId, actor.userId].every(isUuid)) throw new RoleStoreError('INVALID', 'Invalid member.');
  await lockAppEditor(tx, app, orgId);
  await tx.execute(sql`select set_config('kitstak.role_actor',${actor.userId},true)`);
  const members = await queryRows<{ user_id: string; role: string }>(
    tx,
    sql`
    SELECT user_id, role FROM core.member WHERE organization_id=${orgId}::uuid
      AND user_id IN (${userId}::uuid, ${actor.userId}::uuid)
      AND lower(role) !~ '(^|,)[[:space:]]*deactivated:'`,
  );
  const me = members.find((m) => m.user_id === actor.userId);
  if (!me || !members.some((m) => m.user_id === userId))
    throw new RoleStoreError('NOT_FOUND', 'That member is unavailable.');
  const assigned = await assignmentsByMember(tx, orgId, app);
  const target = assigned.get(userId) ?? [];
  const assignments = unscopedAssignments(
    assigned.get(actor.userId) ?? [],
    app === 'crew' ? { site: 'all' } : {},
  );
  const principal = { kind: 'session', orgId, userId: actor.userId, assignments } as const;
  const owner = app + '.owner';
  const grantor: Grantor = {
    principal,
    freshSession: isFresh(actor.signedInAt),
    appOwner: assignments.some((a) => a.role === owner && a.permissions.length),
    orgOwnerOrAdmin: usesCoreRoles('core')
      ? (
          await queryRows<{ allowed: boolean }>(
            tx,
            sql`select core.role_editor_admin(${orgId}::uuid,${actor.userId}::uuid) as allowed`,
          )
        )[0]?.allowed === true
      : me.role.split(',').some((r) => ['owner', 'admin'].includes(r.trim())),
  };
  if (!authorize(principal, app + '.roles.manage', { orgId }, { entitlements: 'gated' }).allow) {
    throw new RoleStoreError('REFUSED', 'You cannot change roles.');
  }
  const prior = target.filter((a) => !getTemplate(a.role)?.addOn);
  if (
    prior.length > 1 ||
    prior.some(
      (a) => !getTemplate(a.role) || Object.keys(a.scopes ?? {}).some((k) => app !== 'crew' || k !== 'site'),
    )
  ) {
    throw new RoleStoreError('REFUSED', 'Manage this member’s multiple or custom grants in Core.');
  }
  if (
    prior.some((a) => a.role === owner) &&
    role !== 'owner' &&
    ![...assigned].some(([id, grants]) => id !== userId && grants.some((a) => a.role === owner))
  ) {
    throw new RoleStoreError('REFUSED', 'Keep at least one owner.');
  }
  const template = role === 'none' ? null : templateFor(app, app + '.' + role);
  if (role !== 'none' && (!template || template.addOn)) throw new RoleStoreError('INVALID', 'Invalid role.');
  // A switch may change a dependent grant only while its base template is still present.
  if (options.addOnOnly && (!template || prior[0]?.role !== template.id))
    throw new RoleStoreError('REFUSED', 'The role changed. Refresh and try again.');
  const next = template ? [template] : [];
  if (app === 'ledger' && role === 'bookkeeper' && options.canApproveBills)
    next.push(getTemplate('ledger.approves_bills')!);
  if (app === 'pulse' && template && options.seesMoney) next.push(getTemplate('pulse.sees_money')!);
  const scopes: Scopes =
    app === 'crew'
      ? { site: role === 'supervisor' || role === 'lead' ? (options.siteIds ?? 'all') : 'all' }
      : {};
  // Switching an add-on off keeps the existing base assignment in place.
  const permissions = options.addOnOnly && next.length === 1 ? [] : next.flatMap((t) => t.permissions);
  const refusal = grantRefusal(grantor, {
    app,
    permissions,
    makesOwner: role === 'owner' || prior.some((a) => a.role === owner),
  });
  if (refusal) refuse(refusal);
  if (
    permissionsNotReached(grantor, app, permissions, scopes).length ||
    prior.some((a) => permissionsNotReached(grantor, app, a.permissions, a.scopes ?? {}).length)
  ) {
    throw new RoleStoreError('REFUSED', 'You cannot change roles outside your scope.');
  }
  for (const current of target) {
    if (options.addOnOnly && current.role === template?.id) continue;
    if (
      getTemplate(current.role)?.addOn &&
      current.role !== 'pulse.sees_money' &&
      current.role !== 'ledger.approves_bills'
    )
      continue;
    const [result] = await queryRows(
      tx,
      sql`delete from core.member_roles where org_id=${orgId}::uuid
      and app=${app} and user_id=${userId}::uuid and template=${current.role} returning id`,
    );
    if (!result) throw new RoleStoreError('BUSY', 'The role changed. Refresh and try again.');
  }
  for (const t of next) {
    if (options.addOnOnly && t === template) continue;
    await tx.execute(sql`insert into core.member_roles(org_id,user_id,app,template,scopes,granted_by)
      values(${orgId}::uuid,${userId}::uuid,${app},${t.id},${JSON.stringify(normalizeScopes(scopes))}::jsonb,${actor.userId}::uuid)`);
  }
}

/** Map safe, expected role editor refusals to the caller's domain error, preserving unexpected exceptions. */
export function roleEditorFailure(forbidden: (message: string) => Error) {
  return (error: unknown): never => {
    if (error instanceof RoleStoreError) throw forbidden(error.message);
    throw error;
  };
}

/**
 * Better Auth writes core.member. Check exactly the additional assignments the
 * lifecycle trigger can issue as a consequence, even before a reader switch.
 * No grants are inferred from the actor's legacy membership in other apps.
 */
export async function canDelegateInheritedRoles(
  db: Pick<Executor, 'execute'>,
  input: InheritedRoleInput,
): Promise<boolean> {
  return checkInheritedRoles(db, input, isFresh(input.signedInAt));
}

interface InheritedRoleInput {
  orgId: string;
  actorId: string;
  targetId?: string;
  previous: readonly string[];
  next: readonly string[];
  orgOwnerOrAdmin: boolean;
  signedInAt: Date | string | null;
}

/**
 * A suspension hides the member from active readers, but never erases explicit,
 * custom or scoped assignments. Check those rows before they become live again.
 * Owner checks also cover removal and suspension, which take away app ownership.
 */
export async function canChangeMembership(
  db: Pick<Executor, 'execute'>,
  input: {
    orgId: string;
    actorId: string;
    targetId: string;
    action: 'activate' | 'deactivate' | 'update' | 'remove';
    keepsOwner?: boolean;
    signedInAt: Date | string | null;
  },
): Promise<boolean> {
  const { orgId, actorId, targetId, action } = input;
  if (![orgId, actorId, targetId].every(isUuid)) return false;
  const [row] = await queryRows<{ actor: string; target: string; billing: boolean }>(
    db,
    sql`SELECT a.role AS actor,m.role AS target,
    EXISTS(SELECT FROM core.billing_managers b WHERE b.org_id=m.organization_id AND b.user_id=m.user_id) AS billing
    FROM core.member a JOIN core.member m ON m.organization_id=a.organization_id
    WHERE a.organization_id=${orgId}::uuid AND a.user_id=${actorId}::uuid AND m.user_id=${targetId}::uuid`,
  );
  const suspended = /(^|,)\s*deactivated:/i;
  if (
    !row ||
    suspended.test(row.actor) ||
    (action !== 'remove' && suspended.test(row.target) !== (action === 'activate'))
  )
    return false;
  const parts = (role: string) =>
    role
      .toLowerCase()
      .split(',')
      .map((r) => r.trim())
      .filter(Boolean);
  const access = await coreAccess(db, orgId, actorId, parts(row.actor));
  const targetRoles = parts(row.target.replace(/^deactivated:/i, ''));
  const owner = access.hasTemplate('owner');
  const leaving = action === 'remove' && actorId === targetId;
  if (!leaving && !access.can(action === 'remove' ? 'core.members.delete' : 'core.members.update'))
    return false;
  if (
    !leaving &&
    !owner &&
    (targetRoles.includes('owner') ||
      (action !== 'update' && (row.billing || targetRoles.includes('billing'))))
  )
    return false;
  const retained = assignmentsOf(await assignmentRows(db, orgId, targetId, null, false));
  // Self-service leave needs no member administration right, but it deletes
  // product ownership as well. A scoped or suspended owner cannot take over.
  for (const assignment of retained.values()) {
    if (!isOwnerTemplate(assignment.role) || suspended.test(row.target)) continue;
    const requiredScope =
      assignment.app === 'crew' ? 'site' : assignment.app === 'projects' ? 'project' : null;
    const protectsOwner =
      assignment.role === 'core.owner'
        ? action === 'remove' ||
          action === 'deactivate' ||
          (action === 'update' && targetRoles.includes('owner') && !input.keepsOwner)
        : leaving &&
          usesCoreRoles(assignment.app) &&
          (!requiredScope || assignment.scopes?.[requiredScope] === 'all') &&
          Object.values(assignment.scopes ?? {}).every((scope) => scope === 'all');
    if (!protectsOwner) continue;
    const [other] = await queryRows<{ id: string }>(
      db,
      sql`SELECT mr.id FROM core.member_roles mr
      JOIN core.member m ON m.organization_id=mr.org_id AND m.user_id=mr.user_id
      WHERE mr.org_id=${orgId}::uuid AND mr.user_id<>${targetId}::uuid
      AND mr.app=${assignment.app} AND mr.template=${assignment.role}
      ${requiredScope ? sql`AND mr.scopes->>${requiredScope}::text = 'all'` : sql``}
      AND lower(m.role) !~ '(^|,)[[:space:]]*deactivated:'
      AND NOT EXISTS(SELECT FROM jsonb_each(mr.scopes) d WHERE d.value <> '"all"'::jsonb) LIMIT 1`,
    );
    if (!other) return false;
  }
  if (leaving) return true;
  const freshSession = isFresh(input.signedInAt);
  const grants = await loadAssignments(db, { orgId, userId: actorId });
  // Reactivation restores the entire retained set at once, including the
  // deny-only rows created alongside scoped grants by the WMS backfill.
  const restored = { assignments: [...retained.values()] };
  for (const assignment of retained.values()) {
    const app = roleAppOf(assignment.app);
    if (!app) return false;
    const owns = isOwnerTemplate(assignment.role);
    if (assignment.role === 'core.billing' && action !== 'update' && !owner) return false;
    if (action !== 'activate' && !owns) continue;
    // A normal role edit can demote an inherited app owner only when the old
    // membership supplied the owner template. Explicit product roles survive.
    if (action === 'update' && app !== 'core' && !targetRoles.includes('owner')) continue;
    const scopes = assignment.scopes ?? {};
    const assignments =
      app === 'core'
        ? access.assignments
        : unscopedAssignments(
            grants.filter((g) => g.app === app),
            scopes,
          );
    const grantor: Grantor = {
      principal: { kind: 'session', orgId, userId: actorId, assignments },
      orgOwnerOrAdmin: owner || access.hasTemplate('admin'),
      appOwner: assignments.some((a) => a.role === app + '.owner' && a.permissions.length > 0),
      freshSession,
    };
    if (owns && !grantor.appOwner) return false;
    if (
      action === 'activate' &&
      (grantRefusal(grantor, {
        app,
        permissions: assignment.permissions,
        denies: fieldDenies(restored, app),
        makesOwner: owns,
      }) ||
        permissionsNotReached(grantor, app, assignment.permissions, scopes).length)
    )
      return false;
  }
  return action !== 'activate' || targetRoles.every((role) => access.canDelegate(role, input.signedInAt));
}

/** Revalidate only an existing pending invitation. Never use for issuing new grants. */
export async function canAcceptInvitationGrant(
  db: Pick<Executor, 'execute'>,
  input: { orgId: string; invitationId: string; actorId: string; role: string },
): Promise<boolean> {
  const { orgId, invitationId, actorId, role } = input;
  if (![orgId, invitationId, actorId].every(isUuid)) return false;
  const [row] = await queryRows<{ member_role: string; team_id: string | null; fresh: boolean }>(
    db,
    sql`SELECT m.role AS member_role, i.team_id,
          EXISTS (SELECT FROM core.verification v
            WHERE v.identifier='invite-grant:' || i.id::text AND v.expires_at > now()
              AND v.value=jsonb_build_array(i.organization_id,i.inviter_id,lower(i.email),coalesce(i.role,'member'),i.team_id)::text
          ) AS fresh
        FROM core.invitation i JOIN core.member m
          ON m.organization_id=i.organization_id AND m.user_id=i.inviter_id
        WHERE i.organization_id=${orgId}::uuid AND i.id=${invitationId}::uuid
          AND i.inviter_id=${actorId}::uuid AND coalesce(i.role,'member')=${role}
          AND i.status='pending' AND i.expires_at > now()`,
  );
  if (!row || /(^|,)\s*deactivated:/i.test(row.member_role)) return false;
  const parts = (text: string) =>
    text
      .toLowerCase()
      .split(',')
      .map((r) => r.trim())
      .filter(Boolean);
  const next = parts(role);
  const access = await coreAccess(db, orgId, actorId, parts(row.member_role));
  if (
    !next.length ||
    !access.can('core.invitations.create') ||
    (row.team_id && !access.can('core.teams.update'))
  )
    return false;
  const grantor: Grantor = {
    principal: { kind: 'session', orgId, userId: actorId, assignments: access.assignments },
    appOwner: access.hasTemplate('owner'),
    orgOwnerOrAdmin: access.hasTemplate('owner') || access.hasTemplate('admin'),
    freshSession: row.fresh,
  };
  for (const name of next) {
    const template = templateFor('core', 'core.' + name);
    if (
      !template ||
      !template.permissions.every(access.can) ||
      grantRefusal(grantor, {
        app: 'core',
        permissions: template.permissions,
        makesOwner: name === 'owner',
      })
    )
      return false;
  }
  return checkInheritedRoles(
    db,
    { orgId, actorId, previous: [], next, orgOwnerOrAdmin: grantor.orgOwnerOrAdmin, signedInAt: null },
    row.fresh,
  );
}

async function checkInheritedRoles(
  db: Pick<Executor, 'execute'>,
  input: InheritedRoleInput,
  freshSession: boolean,
): Promise<boolean> {
  const { orgId, actorId, targetId } = input;
  const products = await queryRows<{ app: RoleApp }>(
    db,
    sql`SELECT app FROM core.role_cutover WHERE org_id=${orgId}::uuid AND app NOT IN ('core','wms')`,
  );
  for (const { app } of products) {
    // The same rule and allowlist as core.sync_member_templates in 0050.
    let fallback: string | null = null;
    if (app === 'pulse' || app === 'crew' || app === 'ledger') {
      const schema = sql.identifier(app);
      const [settings] = await queryRows<{ explicit: boolean; fallback: string | null }>(
        db,
        sql`SELECT EXISTS(SELECT FROM ${schema}.member_roles WHERE org_id=${orgId}::uuid
          AND user_id=${targetId ?? null}::uuid) AS explicit,
          (SELECT default_member_role FROM ${schema}.settings WHERE org_id=${orgId}::uuid) AS fallback`,
      );
      if (settings?.explicit) continue;
      fallback = settings?.fallback ?? null;
    }
    const gained = await queryRows<{ role: string }>(
      db,
      sql`SELECT unnest(core.inherited_templates(${app}, string_to_array(${input.next.join(',')},','), ${fallback})) AS role
          EXCEPT SELECT unnest(core.inherited_templates(${app}, string_to_array(${input.previous.join(',')},','), ${fallback}))`,
    );
    if (!gained.length) continue;
    const scopes: Scopes = app === 'crew' ? { site: 'all' } : app === 'projects' ? { project: 'all' } : {};
    const assignments = unscopedAssignments(
      await loadAssignments(db, { orgId, userId: actorId, app }),
      scopes,
    );
    const grantor: Grantor = {
      principal: { kind: 'session', orgId, userId: actorId, assignments },
      appOwner: assignments.some((a) => a.role === app + '.owner' && a.permissions.length > 0),
      orgOwnerOrAdmin: input.orgOwnerOrAdmin,
      freshSession,
    };
    for (const { role } of gained) {
      const template = templateFor(app, app + '.' + role);
      if (
        !template ||
        grantRefusal(grantor, {
          app,
          permissions: template.permissions,
          makesOwner: role === 'owner',
        }) ||
        permissionsNotReached(grantor, app, template.permissions, scopes).length
      )
        return false;
    }
  }
  return true;
}
