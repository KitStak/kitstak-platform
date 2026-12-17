/**
 * PERMISSION_REGISTRY §6.1 supplement. The existing golden/wms.json checks
 * pre-seed fallback and one artificial permission. These are real role rows.
 * Inputs come from aa258414375efac852ec223989156b0ea9959580. Expectations
 * were frozen using the pure pre-T-08 wmsEffectivePermissions at 8a2f27ae
 * (19321ce3^). The two commits have byte-identical permission catalogs.
 */
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { NAMES } from '@kitstak/permissions/apps/wms';
import { effectivePermissions, fieldDenies } from '@kitstak/permissions/effective';
import { withImpliedViews } from '@/lib/grid-defs/admin/roles';
import { COUNT_EXECUTE_PERMISSIONS } from '@/lib/grid-defs/counts/count-grids';
import {
  DEFAULT_ROLE_PERMISSIONS,
  PERMISSION_KEYS,
  SUPERVISOR_CLERK_PERMISSIONS,
} from '@/server/auth/permission-catalog';
import { allows, loadPermissions, type PermissionGrant, type Restriction } from '@/server/auth/permissions';
import { CLIENT_ROLE_PERMISSIONS, USER_SPECS } from '@/server/db/seed/access';
import { assignRole, seededDb, type SeededDb } from './fixtures';
import golden from './golden/wms-role-rows.json';

type Scenario = keyof typeof golden.snapshots;
type Legacy = keyof typeof DEFAULT_ROLE_PERMISSIONS;
type Row = { permissions: readonly string[]; restrictions?: readonly Restriction[] };
const floor = ['inventory.count_plans.view'];
const task = 'fulfillment.task_details.execute_task';
// admin-settings/f110-grant-limit.test.ts, including a custom pre-F-110 Supervisor.
const supervisor = withImpliedViews([
  'settings.roles.view',
  'settings.roles.create',
  'settings.roles.edit',
  'settings.roles.manage_restrictions',
  'settings.users.view',
  'settings.users.create',
  'settings.users.edit',
  'settings.users.import_file',
  ...floor,
]);
const restricted = ['carrier_cost'] as const;
// foundation-f3/permissions.test.ts includes an unknown key and repeated deny.
const clerk: Row = { permissions: ['inventory.atp.view', 'bogus.key.x'], restrictions: restricted };
const audit: Row = {
  permissions: ['reports.change_log.view'],
  restrictions: ['carrier_cost', 'rate_shopping_data'],
};
const cases: Record<Scenario, [Legacy, ...Row[]]> = {
  admin: ['admin', { permissions: DEFAULT_ROLE_PERMISSIONS.admin }],
  manager: ['manager', { permissions: DEFAULT_ROLE_PERMISSIONS.manager }],
  operator: ['operator', { permissions: DEFAULT_ROLE_PERMISSIONS.operator }],
  viewer: ['viewer', { permissions: DEFAULT_ROLE_PERMISSIONS.viewer }],
  client: [
    'viewer',
    {
      permissions: CLIENT_ROLE_PERMISSIONS,
      restrictions: ['carrier_cost', 'carrier_account_data', 'rate_shopping_data'],
    },
  ],
  clerk: ['operator', clerk],
  audit: ['operator', audit],
  union: ['operator', clerk, audit],
  restrictedAdmin: ['admin', { permissions: [], restrictions: ['carrier_cost', 'carrier_account_data'] }],
  narrowAdmin: ['admin', { permissions: ['inventory.atp.view'] }],
  empty: ['viewer', { permissions: [] }],
  floor: ['operator', { permissions: floor }],
  restrictedFloor: ['operator', { permissions: floor, restrictions: restricted }],
  shiftSupervisor: ['operator', { permissions: supervisor }],
  strong: ['operator', { permissions: [...supervisor, 'fulfillment.shipment_orders.view'] }],
  restrictedLead: ['operator', { permissions: supervisor, restrictions: restricted }],
  nightSupervisor: [
    'operator',
    {
      permissions: DEFAULT_ROLE_PERMISSIONS.manager.filter((k) => !SUPERVISOR_CLERK_PERMISSIONS.includes(k)),
    },
  ],
  // fulfillment-jobs/assign-eligibility and foundation-f3/f114-assignees.
  taskClerk: ['operator', { permissions: [task] }],
  countClerk: ['operator', { permissions: [task, ...COUNT_EXECUTE_PERMISSIONS] }],
};

let t: SeededDb;
let orgId: string;
beforeAll(async () => {
  t = await seededDb();
  await t.pg.exec(readFileSync('../../packages/db/drizzle/0022_core_roles.sql', 'utf8'));
  const result = await t.pg.query<{ organization_id: string }>(
    'select organization_id from core.member where user_id=$1',
    [t.ids.operator],
  );
  orgId = result.rows[0]!.organization_id;
}, 60000);

afterEach(async () => {
  vi.unstubAllEnvs();
  await t.pg.exec('delete from wms.roles; delete from core.member_roles; delete from core.roles');
});
afterAll(async () => t?.close());

it('pins all legacy WMS names to T-10 registry IDs and covers each seeded role pair', () => {
  expect(Object.fromEntries(PERMISSION_KEYS.map((key) => [key, NAMES[key]]))).toEqual(golden.names);
  const pairs = new Set(USER_SPECS.map((s) => s.role + '/' + s.roleKey));
  expect([...pairs].sort()).toEqual([
    'admin/admin',
    'manager/manager',
    'operator/operator',
    'viewer/client',
    'viewer/viewer',
  ]);
});

function checkGrant(key: Scenario, grant: PermissionGrant, reader: 'legacy' | 'core') {
  const expected = golden.snapshots[key];
  const names: Record<string, string> = golden.names;
  expect([...grant.permissions].sort()).toEqual(expected.permissions);
  expect([...grant.restrictions].sort()).toEqual(expected.restrictions);
  const principal = { assignments: grant.assignments! };
  expect([...effectivePermissions(principal, 'wms')].sort()).toEqual(
    expected.permissions.map((p) => names[p]).sort(),
  );
  // Legacy admins carry field restrictions on the grant only. Core keeps
  // them in a second, deny-only assignment (role-backfill.db.test.ts).
  const expectedDenies = reader === 'legacy' && key === 'restrictedAdmin' ? [] : expected.restrictions;
  expect(fieldDenies(principal, 'wms')).toEqual(expectedDenies.map((k) => 'wms.' + k));
  expect(
    PERMISSION_KEYS.filter((k) => allows({ ...grant, user: { id: t.ids.operator, orgId } }, [k])).sort(),
  ).toEqual(expected.permissions);
}

it.each(Object.keys(cases) as Scenario[])(
  'WMS %s role rows preserve exact legacy keys, Core IDs, denies and access checks',
  async (key) => {
    const [role, ...rows] = cases[key];
    const user = { id: t.ids.operator, role, orgId, allClients: true };
    vi.stubEnv('KITSTAK_CORE_ROLE_APPS', '');
    for (const [i, row] of rows.entries())
      await assignRole(t, user.id, rows.length === 1 ? key : key + i, row.permissions, row.restrictions);
    const legacy = await loadPermissions(t.db, user);
    expect(legacy.roleKeys).toHaveLength(rows.length);
    checkGrant(key, legacy, 'legacy');

    // Exercise the real Core reader on the translated rows, independently of
    // the frozen expectations. This checks reader equivalence only. The
    // migration itself rejects unknown keys before writing any rows.
    const scopes = { warehouse: 'all', client: 'all' };
    if (role === 'admin') {
      await t.pg.query(
        "insert into core.member_roles(org_id,user_id,app,template,scopes) values($1,$2,'wms','wms.admin',$3)",
        [orgId, user.id, scopes],
      );
    }
    if (role !== 'admin' || legacy.restrictions.length) {
      const roleId = randomUUID();
      await t.pg.query("insert into core.roles(id,org_id,app,label) values($1,$2,'wms',$3)", [
        roleId,
        orgId,
        key,
      ]);
      const principal = { assignments: legacy.assignments! };
      const permissions = role === 'admin' ? [] : [...effectivePermissions(principal, 'wms')];
      const denies = legacy.restrictions.map((k) => 'wms.' + k);
      await t.pg.query(
        `insert into core.role_permissions(role_id,permission,effect)
       select $1::uuid,unnest($2::text[]),'grant' union all select $1::uuid,unnest($3::text[]),'deny'`,
        [roleId, permissions, denies],
      );
      await t.pg.query(
        "insert into core.member_roles(org_id,user_id,app,role_id,scopes) values($1,$2,'wms',$3,$4)",
        [orgId, user.id, roleId, scopes],
      );
    }
    vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'wms');
    const core = await loadPermissions(t.db, user, { warehouseIds: [t.ids.wh1], clientIds: 'all' });
    checkGrant(key, core, 'core');
  },
);
