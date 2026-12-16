import { parseOrgRole as ledgerApp } from '../../../apps/ledger/src/lib/permissions';
import { parseOrgRole as pulseApp } from '../../../apps/pulse/src/lib/permissions';
import { parseOrgRole as projectApp } from '../../../apps/projects/src/lib/permissions';
import { parseOrgRole as ledgerBridge } from '../../ledger-bridge/src/access';
import { parseOrgRole as pulseBridge } from '../../pulse-bridge/src/access';
import { parseOrgRole as projectBridge } from '../../pm-bridge/src/permissions';
import { isSuspendedMember } from '../../../apps/wms/src/server/auth/member-status';
import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { membershipRoles, orgAllows } from '../../../apps/portal/src/lib/org-permissions';
import { parseRoles } from '../../../apps/crm/src/server/rbac/permissions';
import { parseOrgRole as crewRole } from '../../crew-bridge/src/access';
import { coreAccess } from '../../db/src/member-roles';
import { wmsAssignments, wmsEffectivePermissions, wmsWarehouseReach } from '../../db/src/wms-access';
import { effectivePermissions, fieldDenies } from '../src/effective';
import { fromToday } from '../src/registry';
import { ACCEPTED_DIFFS } from './accepted-diffs';
import core from './golden/core.json';
import wms from './golden/wms.json';
import { legacyGrants } from './legacy-grants';

afterEach(() => vi.unstubAllEnvs());

it('only changes Portal setup for the D2 role lists, across the entire frozen Core permission set', async () => {
  vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'core');
  const baseline = legacyGrants();
  const seen = [];
  for (const [input, [tokenManager]] of Object.entries(core.access)) {
    const roles = input.split(',').filter((r) => Object.hasOwn(core.statements, r));
    const before = new Set(roles.flatMap((r) => baseline.get('core.' + r) ?? []));
    // §4.9 D2 documents the old setup check separately from the frozen token decision.
    if (!['owner', 'admin'].includes(input.split(',')[0])) before.delete('portal.setup.manage');
    expect(before.has('core.api_tokens.manage_all'), input).toBe(tokenManager);
    const userId = randomUUID();
    const rows = roles.map((role) => ({
      id: randomUUID(),
      user_id: userId,
      app: 'core',
      template: 'core.' + role,
      scopes: {},
      role_id: null,
      permissions: null,
    }));
    const db = { execute: vi.fn(async () => rows) };
    const access = await coreAccess(db, randomUUID(), userId, membershipRoles(input));
    if (roles.length) expect(db.execute).toHaveBeenCalledOnce();
    const after = effectivePermissions(access, 'core');
    for (const permission of new Set([...before, ...after])) {
      const allowed = access.can(permission);
      expect(allowed, input + ' ' + permission).toBe(after.has(permission));
      expect(orgAllows(input, permission), input + ' ' + permission).toBe(allowed);
      if (allowed !== before.has(permission)) {
        seen.push({ input, permission, before: before.has(permission), after: allowed });
      }
    }
  }
  // Exact equality catches both unapproved changes and stale exceptions.
  expect(seen).toEqual(
    ACCEPTED_DIFFS.filter((entry) => entry.decision === 'D2').map(({ input, permission, before, after }) => ({
      input,
      permission,
      before,
      after,
    })),
  );
});

it.each([
  'deactivated:member,admin',
  'DEACTIVATED:member,admin',
  'member, DeActivated:admin',
  'member, deactivated:admin',
  'admin,deactivated:owner,member',
])('denies the entire suspended list %s even when a second role would grant access', async (raw) => {
  expect(parseRoles(raw)).toEqual([]);
  expect(isSuspendedMember(raw)).toBe(true);
  for (const parse of [crewRole, ledgerApp, pulseApp, projectApp, ledgerBridge, pulseBridge, projectBridge]) {
    expect(parse(raw)).toBeNull();
    expect(parse('owner,member')).toBe('owner');
  }
  expect(membershipRoles(raw)).toEqual([]);
  expect(orgAllows(raw, 'portal.setup.manage')).toBe(false);
  vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'core');
  const db = { execute: vi.fn(async () => []) };
  const access = await coreAccess(db, randomUUID(), randomUUID(), membershipRoles(raw));
  expect(access.can('core.members.update')).toBe(false);
  expect(db.execute).not.toHaveBeenCalled();
});

// Seed access.ts assigns Client a restricted subset of Viewer. The custom
// Night Supervisor in f110-grant-limit.test.ts predates the five D8 additions.
const client = wms.viewer[0].filter(
  (key) =>
    /^(fulfillment|inventory|reports|mobile)\./.test(key) ||
    ['settings.my_profile.view', 'settings.change_password.view'].includes(key),
);
const clerk = [
  'fulfillment.shipment_orders.create_return_label',
  'fulfillment.job_management.print_packing_list',
  'fulfillment.job_management.print_mobile_cart_layout',
  'mobile.picking.alternate_license_plate',
  'mobile.picking.inventory_lookup_by_lp_product',
];
const night = wms.manager[0].filter((key) => !clerk.includes(key));
it.each([
  { name: 'Client', legacyRole: 'viewer', keys: client },
  { name: 'Night Supervisor', legacyRole: 'manager', keys: night },
])(
  'preserves explicit WMS $name permissions without legacy fallback or D8 expansion',
  ({ legacyRole, keys }) => {
    expect(night.length).toBe(wms.manager[0].length - 5);
    const input = {
      legacyRole,
      hasProfile: true,
      roleCount: 1,
      granted: [...keys, null, 'unknown'],
      restrictions: ['carrier_cost'],
    };
    const assignments = wmsAssignments(input);
    expect([...wmsEffectivePermissions(input)].sort()).toEqual(keys);
    expect(effectivePermissions({ assignments }, 'wms')).toEqual(
      new Set(keys.flatMap((key) => fromToday('wms', key))),
    );
    expect(fieldDenies({ assignments }, 'wms')).toEqual(['wms.carrier_cost']);
    expect(wmsWarehouseReach({ legacyRole, linkedCount: 0 })).toBe('none');
  },
);
