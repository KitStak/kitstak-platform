// PR-4. One frozen organization and home app per run. Only assign known roles.
// Run during a pause in membership/role edits. Do not switch readers before reviewing parity.
import { deepStrictEqual, ok } from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PoolClient } from 'pg';
import { assignTemplate, getTemplate, type RoleAssignment } from '@kitstak/permissions';
import * as crew from '../../crew-bridge/src/access';
import * as pulse from '../../pulse-bridge/src/access';
import { pulseAssignments } from '../../pulse-bridge/src/permissions';
import * as ledger from '../../ledger-bridge/src/access';
import { isLedgerRole } from '../../ledger-bridge/src/types';
import { parseOrgRole } from '../../pm-bridge/src/permissions';
import { createPgPool } from '../src/client-pg';
import { isUuid } from '../src/programs/executor';
import { ROLE_APPS, normalizeScopes, loadAssignments, type RoleApp } from '../src/member-roles';
import { wmsAssignments, isWmsAdminRole } from '../src/wms-access';
import { isPermissionKey } from '../src/wms-permission-catalog';
import { RETIRED_WMS_PERMISSIONS } from '../src/wms-retired-permissions';
import { assertWmsSchemaName, wmsSchemaNameForOrg } from '../src/wms-tenants';

interface Member {
  orgId: string;
  userId: string;
  role: string;
}

async function warehouse(c: PoolClient, member: Member): Promise<readonly RoleAssignment[]> {
  const { orgId, userId } = member;
  const tenant = await c.query('select schema_name, status from core.wms_tenants where org_id=$1', [orgId]);
  if (!tenant.rowCount) return [];
  const row = tenant.rows[0];
  ok(row.status === 'active', 'Inactive warehouse tenant');
  const s = assertWmsSchemaName(row.schema_name);
  ok(s === 'wms' || s === wmsSchemaNameForOrg(orgId), 'Tenant schema mismatch');
  const {
    rows: [profile],
  } = await c.query(
    `
    select p.legacy_role, p.all_clients,
      array(select warehouse_id from ${s}.user_warehouses where user_id=$2 order by 1) as warehouses,
      array(select client_id from ${s}.user_clients where user_id=$3 order by 1) as clients
    from ${s}.user_profiles p left join ${s}.users u on u.id=$4
    where p.user_id=$1 and u.is_active is distinct from false`,
    [userId, userId, userId, userId],
  );
  if (!profile) return [];
  const { rows } = await c.query(
    `
    select r.id, r.restrictions, array(select permission from ${s}.role_permissions where role_id=r.id order by 1) as grants
    from ${s}.user_roles u join ${s}.roles r on r.id=u.role_id where u.user_id=$1`,
    [userId],
  );
  // Keys removed from the catalog can still be on an old role. They grant nothing and are left behind.
  const granted = rows.flatMap((r) => r.grants).filter((key) => !RETIRED_WMS_PERMISSIONS.includes(key));
  const restrictions = rows.flatMap((r) => r.restrictions ?? []);
  ok(granted.every(isPermissionKey), 'Unknown WMS permission');
  ok(
    restrictions.every((r) => ['carrier_cost', 'carrier_account_data', 'rate_shopping_data'].includes(r)),
    'Unknown WMS restriction',
  );
  const admin = isWmsAdminRole(profile.legacy_role);
  const held = wmsAssignments({
    legacyRole: profile.legacy_role,
    hasProfile: true,
    roleCount: rows.length,
    granted,
    restrictions,
  });
  ok(held.length, 'Unknown WMS fallback');
  const scopes = {
    warehouse: admin ? 'all' : profile.warehouses,
    client: profile.all_clients ? 'all' : profile.clients,
  };
  // Legacy admins bypass grants but still carry the original field restrictions.
  if ((!rows.length || admin) && !restrictions.length) return held.map((a) => ({ ...a, scopes }));
  // A restricted admin still needs the real admin template for admin-only
  // actions. Keep field denies in a separate assignment with no grants, so
  // revoking that template can never leave a second copy of admin privileges.
  return [
    ...(admin ? held.map((a) => ({ ...a, scopes })) : []),
    {
      app: 'wms',
      role: 'custom',
      scopes,
      permissions: admin ? [] : [...new Set(held.flatMap((a) => a.permissions))],
      denies: [...new Set(restrictions.map((r) => 'wms.' + r))],
    },
  ];
}

async function plan(c: PoolClient, m: Member, app: RoleApp): Promise<readonly RoleAssignment[]> {
  const parts = [...new Set(m.role.split(',').map((r) => r.trim()))];
  ok(
    parts.every((r) => getTemplate('core.' + r)),
    'Unrecognized membership',
  );
  const args = [m.orgId, m.userId];
  if (app === 'core') {
    const manager = await c.query('select 1 from core.billing_managers where org_id=$1 and user_id=$2', args);
    if (manager.rowCount && !parts.includes('billing')) parts.push('billing');
    return parts.map((r) => assignTemplate('core.' + r));
  }
  if (app === 'crm')
    return parts.filter((r) => getTemplate('crm.' + r)).map((r) => assignTemplate('crm.' + r));
  if (app === 'projects') {
    const role = parseOrgRole(m.role);
    return role ? [assignTemplate('projects.' + role, { project: 'all' })] : [];
  }
  if (app === 'wms') return warehouse(c, m);
  // app is narrowed to a constant from ROLE_APPS before interpolation.
  const {
    rows: [row],
  } = await c.query(
    `select mr.*, s.default_member_role as fallback
    from (select 1) anchor
    left join ${app}.member_roles mr on mr.org_id=$1 and mr.user_id=$2
    left join ${app}.settings s on s.org_id=$1`,
    args,
  );
  const role = row.role;
  if (app === 'ledger') {
    ok(role == null || isLedgerRole(role), 'Unknown Ledger role');
    ok(['submitter', 'none'].includes(row.fallback ?? 'none'), 'Unknown Ledger default');
    return ledger.resolveAccess({
      orgRole: ledger.parseOrgRole(m.role),
      defaultMemberRole: row.fallback,
      explicit: role
        ? { role, canApproveBills: row.can_approve_bills, seesBalances: row.sees_balances }
        : null,
    }).assignments;
  }
  if (app === 'pulse') {
    const orgRole = pulse.parseOrgRole(m.role);
    if (!orgRole) return [];
    ok(role == null || pulse.isPulseRole(role), 'Unknown Pulse role');
    const defaultMemberRole = row.fallback ?? 'none';
    ok(pulse.isPulseRole(defaultMemberRole), 'Unknown Pulse default');
    const resolved = pulse.resolveAccess({
      orgRole,
      defaultMemberRole,
      explicit: role ? { role, seesMoney: row.sees_money } : null,
    });
    return pulseAssignments(resolved.role, Boolean(role && row.sees_money));
  }
  ok(role == null || crew.isCrewRole(role), 'Unknown Crew role');
  ok(crew.isDefaultMemberRole(row.fallback ?? 'none'), 'Unknown Crew default');
  const person = await c.query(
    "select id from crew.people where org_id=$1 and user_id=$2 and deleted_at is null and status <> 'ended'",
    args,
  );
  ok((person.rowCount ?? 0) <= 1, 'Ambiguous Crew person');
  const access = crew.resolveRole({
    orgRole: crew.parseOrgRole(m.role),
    defaultMemberRole: row.fallback,
    explicit: role ? { role, siteIds: row.site_ids } : null,
    linkedPersonId: person.rows[0]?.id,
  });
  const rows =
    access.role === 'none' ? [] : [assignTemplate('crew.' + access.role, { site: access.siteIds ?? 'all' })];
  if (access.linkedPersonId) rows.push(assignTemplate('crew.linked_person'));
  return rows;
}

async function records(c: PoolClient, args: [string, RoleApp]) {
  const members = await c.query(
    'select * from core.member_roles where org_id=$1 and app=$2 order by id for update',
    args,
  );
  const roles = await c.query(
    'select * from core.roles where org_id=$1 and app=$2 order by id for update',
    args,
  );
  const rights = await c.query(
    'select p.* from core.role_permissions p join core.roles r on p.role_id=r.id where r.org_id=$1 and r.app=$2 order by p.role_id,p.effect,p.permission for update',
    args,
  );
  const cutover = await c.query(
    'select org_id,app from core.role_cutover where org_id=$1 and app=$2 for update',
    args,
  );
  const digest = createHash('sha256')
    .update(JSON.stringify([args, members.rows, roles.rows, rights.rows, cutover.rows]))
    .digest('hex');
  return {
    digest,
    active: cutover.rowCount === 1,
    count: members.rows.length,
    custom: roles.rows.length,
    assignmentIds: members.rows.map((r) => r.id),
    roleIds: roles.rows.map((r) => r.id),
  };
}

function normalized(rows: readonly RoleAssignment[]) {
  return rows
    .map((r) => ({
      role: r.role.startsWith('custom:') ? 'custom' : r.role,
      permissions: [...r.permissions].sort(),
      denies: [...(r.denies ?? [])].sort(),
      scopes: normalizeScopes(r.scopes),
    }))
    .sort((a, b) => a.role.localeCompare(b.role));
}

async function write(c: PoolClient, app: RoleApp, m: Member, row: RoleAssignment) {
  ok(row.app === app, 'Cross-app grant');
  let customId: string | null = null;
  if (row.role === 'custom') {
    ok(app === 'wms', 'Unexpected custom role');
    const {
      rows: [role],
    } = await c.query('insert into core.roles (org_id,app,label) values ($1,$2,$3) returning id', [
      m.orgId,
      app,
      'PR-4 ' + m.userId,
    ]);
    customId = role.id;
    await c.query(
      `insert into core.role_permissions (role_id,permission,effect)
      select $1::uuid,p,'grant' from unnest($2::text[]) p union all
      select $1::uuid,p,'deny' from unnest($3::text[]) p`,
      [customId, row.permissions, row.denies ?? []],
    );
  }
  await c.query(
    'insert into core.member_roles (org_id,user_id,app,template,role_id,scopes) values ($1,$2,$3,$4,$5,$6)',
    [m.orgId, m.userId, app, customId ? null : row.role, customId, normalizeScopes(row.scopes)],
  );
}

async function reverse(c: PoolClient, args: [string, RoleApp], receipt: string) {
  const current = await records(c, args);
  ok(current.active && current.digest === receipt, 'Wrong receipt or role changes after backfill');
  await c.query('delete from core.role_cutover where org_id=$1 and app=$2', args);
  // Refuse to remove anything outside the original, fully matched set.
  const members = await c.query(
    'delete from core.member_roles where org_id=$1 and app=$2 and id=any($3::uuid[])',
    [...args, current.assignmentIds],
  );
  const roles = await c.query(
    "delete from core.roles where org_id=$1 and app=$2 and label like 'PR-4 %' and id=any($3::uuid[])",
    [...args, current.roleIds],
  );
  ok(members.rowCount === current.count && roles.rowCount === current.custom, 'Undo mismatch');
}

/** 0052 preserves the last owner on updates and deletes. A new marker or
 * pre-existing ownerless cutover also needs the same invariant on entry. */
async function assertActiveCoreOwners(c: PoolClient, orgId?: string) {
  const missing = await c.query(
    `select 1 from core.role_cutover cutover
      where cutover.app='core' and ($1::uuid is null or cutover.org_id=$1)
        and not exists (
          select from core.member_roles mr
          join core.member m on m.organization_id=mr.org_id and m.user_id=mr.user_id
          where mr.org_id=cutover.org_id and mr.app='core' and mr.template='core.owner'
            and m.role !~* '(^|,)[[:space:]]*deactivated:'
            and not exists (select from jsonb_each(mr.scopes) s where s.value <> '"all"'::jsonb)
        )
      limit 1`,
    [orgId ?? null],
  );
  ok(missing.rowCount === 0, 'Each organization must have at least one active Core owner');
}

export async function backfill(
  connection: string,
  orgId: string,
  appName: string,
  mode = 'rehearse',
  receipt?: string,
) {
  ok(isUuid(orgId), 'Specify one organization UUID');
  const app = ROLE_APPS.find((a) => a === appName);
  ok(app, 'Specify one home app');
  ok(['apply', 'rehearse', 'undo'].includes(mode), 'Unknown operation');
  ok(mode !== 'undo' || receipt, 'Undo requires the apply receipt');
  ok(mode !== 'rehearse' || !receipt, 'Rehearse takes no receipt');
  const args: [string, RoleApp] = [orgId, app];
  const pool = createPgPool(connection, { max: 1 });
  try {
    const c = await pool.connect();
    try {
      await c.query('begin isolation level serializable');
      await c.query("set local lock_timeout='5s'");
      // Serialize just this tenant. The FK to organization blocks concurrent new grants;
      // records() takes row locks on existing assignments, roles and permissions.
      const locked = await c.query('select id from core.organization where id=$1 for update', [orgId]);
      ok(locked.rowCount === 1, 'Unknown organization');
      if (mode === 'undo' && receipt) {
        ok(
          !(await c.query('select 1 from core.role_bootstrap where app=$1', [app])).rowCount,
          'Disable bootstrap before undo',
        );
        await reverse(c, args, receipt);
        await c.query('commit');
        return { app, mode };
      }
      const before = await records(c, args);
      const replay = mode === 'apply' && !!receipt;
      if (replay)
        ok(before.active && receipt === before.digest, 'Wrong receipt or role changes after backfill');
      else
        ok(
          !before.active && before.count === 0 && before.custom === 0,
          'Existing Core roles require reconciliation',
        );
      const { rows } = await c.query<Member>(
        `select organization_id as "orgId", user_id as "userId", role from core.member
        where organization_id=$1 order by user_id for update`,
        [orgId],
      );
      // The marker remains invisible to other readers until parity checks commit.
      if (!replay) await c.query('insert into core.role_cutover (org_id, app) values ($1,$2)', args);
      const db = drizzle(c);
      let expectedCount = 0;
      for (const member of rows) {
        // Retain dormant assignments as on a normal deactivation, including custom
        // WMS profiles, explicit Crew/Pulse/Ledger roles and billing managers.
        const dormant = /^deactivated:/i.test(member.role.trim());
        const role = member.role.trim().replace(/^deactivated:/i, '');
        const expected = await plan(c, { ...member, role }, app);
        expectedCount += expected.length;
        if (!replay) for (const row of expected) await write(c, app, member, row);
        const actual = await loadAssignments(db, { orgId, userId: member.userId, app });
        deepStrictEqual(
          normalized(actual),
          normalized(dormant ? [] : expected),
          'Read-back role, grant, field or scope mismatch',
        );
      }
      const result = await records(c, args);
      ok(result.active, 'Cutover marker missing');
      if (app === 'core') await assertActiveCoreOwners(c, orgId);
      ok(result.count === expectedCount, 'Assignment count mismatch');
      if (replay) deepStrictEqual(result, before);
      if (mode === 'rehearse') {
        await reverse(c, args, result.digest);
        deepStrictEqual(await records(c, args), before);
        await c.query('rollback');
      } else await c.query('commit');
      return {
        app,
        mode,
        members: rows.length,
        assignments: result.count,
        custom: result.custom,
        ...(mode === 'apply' ? { receipt: result.digest } : {}),
      };
    } catch (e) {
      await c.query('rollback');
      throw e;
    } finally {
      c.release();
    }
  } finally {
    await pool.end();
  }
}

/** Check all tenant markers with new signups locked out until activation commits. */
export async function configureRoleBootstrap(connection: string, appName: string, mode: string) {
  const app = ROLE_APPS.find((a) => a === appName);
  ok(app, 'Specify one home app');
  ok(['ready', 'activate', 'deactivate'].includes(mode), 'Specify ready, activate or deactivate');
  const pool = createPgPool(connection, { max: 1 });
  try {
    const c = await pool.connect();
    try {
      await c.query('begin');
      await c.query("set local lock_timeout='5s'");
      await c.query(
        'lock table core.organization,core.role_cutover,core.role_bootstrap in share row exclusive mode',
      );
      if (mode === 'deactivate') {
        await c.query('delete from core.role_bootstrap where app=$1', [app]);
      } else {
        if (app === 'core') await assertActiveCoreOwners(c);
        const gaps = await c.query(
          'select count(*)::int as missing from core.organization o where not exists(select from core.role_cutover where org_id=o.id and app=$1)',
          [app],
        );
        ok(gaps.rows[0].missing === 0, 'Backfill all organizations before enabling Core readers');
        if (mode === 'activate')
          await c.query('insert into core.role_bootstrap(app) values ($1) on conflict do nothing', [app]);
        ok(
          (await c.query('select 1 from core.role_bootstrap where app=$1', [app])).rowCount,
          'Future organization provisioning is not activated',
        );
      }
      await c.query('commit');
      return { app, mode };
    } catch (error) {
      await c.query('rollback');
      throw error;
    } finally {
      c.release();
    }
  } finally {
    await pool.end();
  }
}
