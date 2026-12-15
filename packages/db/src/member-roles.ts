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
 * executor (like `record-links.ts`), so any app's driver or transaction can call it. Projects locks the recipe creator's membership before accepting a deal wake.
 */
import { sql, type SQL } from 'drizzle-orm';
import {
  appOf,
  fieldDenies,
  getTemplate,
  grantRefusal,
  grantsHere,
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
import { ROLE_APPS, type RoleApp, type StoredScopes } from './schema/core/roles';

export { ROLE_APPS, type RoleApp, type StoredScopes } from './schema/core/roles';
export type { Executor } from './programs/executor';

/** Lock only the candidate's unique membership for a background write. */
export function lockedMembership(orgId: string, userId: SQL) {
  return sql`(select m.user_id,m.role from core.member m
    where m.organization_id=${orgId} and m.user_id=${userId}
    and not exists(select from core.member other where other.organization_id=m.organization_id
      and other.user_id=m.user_id and other.id<>m.id)
    for share of m)`;
}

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

interface RawAssignment {
  id: string;
  app: string;
  template: string | null;
  role_id: string | null;
  scopes: unknown;
  permissions: unknown;
}

async function assignmentRows(
  db: Executor,
  orgId: string,
  userId: string,
  app: RoleApp | null,
  activeOnly: boolean,
): Promise<RawAssignment[]> {
  return queryRows<RawAssignment>(
    db,
    sql`SELECT mr.id::text AS id, mr.app, mr.template, mr.role_id::text AS role_id, mr.scopes,
               CASE WHEN mr.role_id IS NULL THEN NULL ELSE (
                 SELECT coalesce(json_agg(json_build_object('permission', rp.permission, 'effect', rp.effect)
                                          ORDER BY rp.permission), '[]'::json)
                   FROM core.role_permissions rp
                   JOIN core.roles r ON r.id = rp.role_id
                  WHERE rp.role_id = mr.role_id AND r.org_id = mr.org_id AND r.app = mr.app
               ) END AS permissions
          FROM core.member_roles mr
         WHERE mr.org_id = CAST(${orgId} AS uuid)
           AND mr.user_id = CAST(${userId} AS uuid)
           ${app === null ? sql`` : sql`AND mr.app = ${app}`}
           ${
             activeOnly
               ? sql`AND EXISTS (
                   SELECT 1 FROM core.member m
                    WHERE m.organization_id = mr.org_id AND m.user_id = mr.user_id
                      AND lower(btrim(m.role)) NOT LIKE ${DEACTIVATED}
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
  return out;
}

/**
 * Every role the person holds in the organization (or in one app of it), as `authorize()` reads them. Empty for a
 * person who is not an active member. Never returns a permission of another app than the assignment's own.
 */
export async function loadAssignments(db: Executor, input: LoadAssignmentsInput): Promise<RoleAssignment[]> {
  if (!isUuid(input.orgId) || !isUuid(input.userId)) return [];
  const app = input.app === undefined ? null : roleAppOf(input.app);
  if (input.app !== undefined && app === null) return [];
  return [...assignmentsOf(await assignmentRows(db, input.orgId, input.userId, app, true)).values()];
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
  const refusal = grantRefusal(input.grantor, { app, permissions: grants });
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
      const refusal = grantRefusal(input.grantor, { app, permissions: gained, liftsDenies: lifted });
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
      }
      if (!(await lockActiveMember(tx, input.orgId, input.userId)))
        throw new RoleStoreError('NOT_FOUND', 'That person was not found.');
      const refusal = grantRefusal(input.grantor, { app, permissions, makesOwner });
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
