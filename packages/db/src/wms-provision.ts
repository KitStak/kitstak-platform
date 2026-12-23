import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import {
  assignRole,
  coreAccess,
  createCustomRole,
  isFresh,
  loadAssignments,
  RoleStoreError,
  type Executor,
} from './member-roles';
import { queryFirst } from './programs/executor';
import { wmsAssignments, type WmsPermissionInputs } from './wms-access';

interface Profile {
  orgId: string;
  userId: string;
}

/** Only for first profile creation, in the same transaction as the warehouse writes. */
async function lockNewProfile(tx: Executor, { orgId, userId }: Profile, actorId: string) {
  const member = await queryFirst<{ role: string }>(
    tx,
    sql`
    SELECT role FROM core.member WHERE organization_id=${orgId}::uuid AND user_id=${userId}::uuid
      AND lower(role) !~ '(^|,)[[:space:]]*deactivated:' AND core.role_enabled(${orgId}::uuid,'wms')
      FOR UPDATE`,
  );
  if (!member)
    throw new RoleStoreError('REFUSED', 'Warehouse access has not been activated for this member.');
  if (
    await queryFirst(
      tx,
      sql`SELECT 1 FROM core.member_roles WHERE org_id=${orgId}::uuid AND user_id=${userId}::uuid AND app='wms'`,
    )
  )
    throw new RoleStoreError('REFUSED', 'This person already has warehouse roles.');
  await tx.execute(sql`select set_config('kitstak.role_actor',${actorId},true)`);
  return member;
}

/** Only called during new warehouse setup, before its first warehouse exists. */
export async function provisionFirstWarehouseAdmin(tx: Executor, input: Profile) {
  const { orgId, userId } = input;
  const member = await lockNewProfile(tx, input, userId);
  const access = await coreAccess(
    tx,
    orgId,
    userId,
    member.role.split(',').map((r) => r.trim()),
  );
  if (
    !(access.hasTemplate('owner') || access.hasTemplate('admin')) ||
    (await queryFirst(tx, sql`SELECT 1 FROM core.member_roles WHERE org_id=${orgId}::uuid AND app='wms'`))
  )
    throw new RoleStoreError('REFUSED', 'Only an organization owner or admin can start warehouse setup.');
  await tx.execute(sql`INSERT INTO core.member_roles(org_id,user_id,app,template,scopes,granted_by)
    VALUES(${orgId}::uuid,${userId}::uuid,'wms','wms.admin','{"warehouse":"all","client":"all"}',${userId}::uuid)`);
}

interface NewProfile extends Profile, WmsPermissionInputs {
  actorId: string;
  sessionId: string;
  warehouseIds: readonly string[];
  clients: 'all' | readonly string[];
  restrictions: readonly string[];
}

/** Translate the selected roles once. Future profile edits cannot reinstate revoked grants. */
export async function provisionWarehouseProfile(tx: Executor, input: NewProfile) {
  const { orgId, userId, actorId, sessionId } = input;
  const actor = await queryFirst<{ role: string; signed_in_ms: number; now_ms: number }>(
    tx,
    sql`
    SELECT m.role, (extract(epoch from s.created_at)*1000)::float8 AS signed_in_ms,
      (extract(epoch from now())*1000)::float8 AS now_ms
    FROM core.member m JOIN core.session s ON s.user_id=m.user_id
    WHERE m.organization_id=${orgId}::uuid AND m.user_id=${actorId}::uuid
      AND s.id::text=${sessionId} AND s.expires_at>now()
      AND lower(m.role) !~ '(^|,)[[:space:]]*deactivated:' FOR UPDATE OF m`,
  );
  if (!actor || userId === actorId || !input.hasProfile)
    throw new RoleStoreError('REFUSED', 'An active member must assign warehouse access.');
  await lockNewProfile(tx, input, actorId);
  const access = await coreAccess(
    tx,
    orgId,
    actorId,
    actor.role.split(',').map((r) => r.trim()),
  );
  const assignments = await loadAssignments(tx, { orgId, userId: actorId, app: 'wms' });
  const grantor = {
    principal: { kind: 'session', orgId, userId: actorId, assignments },
    appOwner: false,
    orgOwnerOrAdmin: access.hasTemplate('owner') || access.hasTemplate('admin'),
    freshSession: isFresh(Number(actor.signed_in_ms), Number(actor.now_ms)),
  } as const;
  const admin = input.legacyRole === 'admin';
  const scopes = { warehouse: admin ? 'all' : input.warehouseIds, client: input.clients } as const;
  const held = wmsAssignments(input);
  if (!held.length || (admin && !assignments.some((a) => a.role === 'wms.admin')))
    throw new RoleStoreError('REFUSED', 'That warehouse role is unavailable.');
  const base = { orgId, userId, app: 'wms', scopes, grantor } as const;
  if (
    (admin || input.roleCount === 0) &&
    !input.restrictions.length &&
    !assignments.some((a) => a.denies?.length)
  ) {
    await assignRole(tx, { ...base, template: held[0]!.role });
    return;
  }
  const role = await createCustomRole(tx, {
    orgId,
    app: 'wms',
    label: 'WMS profile ' + randomUUID(),
    grantor,
    permissions: [...new Set(held.flatMap((a) => a.permissions))],
    denies: input.restrictions.map((r) => 'wms.' + r),
  });
  await assignRole(tx, { ...base, roleId: role.id });
}
