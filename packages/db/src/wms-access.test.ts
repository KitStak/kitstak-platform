import { describe, expect, test } from 'vitest';
import {
  isWmsSetupRole,
  maySetUpWmsWarehouse,
  wmsEffectivePermissions,
  wmsWarehouseAccess,
  wmsWarehouseReach,
} from './wms-access';
import {
  DEFAULT_ROLE_PERMISSIONS,
  PERMISSION_KEYS,
  SELF_SERVICE_PERMISSIONS,
} from './wms-permission-catalog';

const CLIENTS = 'settings.clients.view';
const ORDERS = 'fulfillment.shipment_orders.view';

describe('who works in a warehouse', () => {
  test('a profile and an active (or missing) users row opens it', () => {
    expect(wmsWarehouseAccess({ id: 1 }, { isActive: true })).toEqual({ ok: true, profile: { id: 1 } });
    expect(wmsWarehouseAccess({ id: 1 }, undefined)).toEqual({ ok: true, profile: { id: 1 } });
  });

  test('a switched off users row refuses, before the profile is looked at', () => {
    expect(wmsWarehouseAccess({ id: 1 }, { isActive: false })).toEqual({
      ok: false,
      reason: 'user_inactive',
    });
    expect(wmsWarehouseAccess(null, { isActive: false })).toEqual({ ok: false, reason: 'user_inactive' });
  });

  test('no profile is an explicit deny', () => {
    expect(wmsWarehouseAccess(undefined, { isActive: true })).toEqual({ ok: false, reason: 'no_profile' });
    expect(wmsWarehouseAccess(null, null)).toEqual({ ok: false, reason: 'no_profile' });
  });
});

describe('effective permissions', () => {
  test('legacy admin holds every catalog key, whatever roles say', () => {
    const got = wmsEffectivePermissions({ legacyRole: 'admin', hasProfile: true, roleCount: 1, granted: [] });
    expect([...got].sort()).toEqual([...PERMISSION_KEYS].sort());
  });

  test('with roles: their known keys plus the self service pages', () => {
    const got = wmsEffectivePermissions({
      legacyRole: 'viewer',
      hasProfile: true,
      roleCount: 1,
      granted: [ORDERS, 'not.a.key', null],
    });
    expect([...got].sort()).toEqual([ORDERS, ...SELF_SERVICE_PERMISSIONS].sort());
  });

  test('with no roles yet: the default set of the legacy role', () => {
    for (const role of ['manager', 'operator', 'viewer'] as const) {
      const got = wmsEffectivePermissions({ legacyRole: role, hasProfile: true, roleCount: 0, granted: [] });
      expect([...got].sort()).toEqual([...new Set(DEFAULT_ROLE_PERMISSIONS[role])].sort());
    }
    // A supervisor (manager) with no roles sees Clients; a viewer does not.
    expect(
      wmsEffectivePermissions({ legacyRole: 'manager', hasProfile: true, roleCount: 0, granted: [] }).has(
        CLIENTS,
      ),
    ).toBe(true);
    expect(
      wmsEffectivePermissions({ legacyRole: 'viewer', hasProfile: true, roleCount: 0, granted: [] }).has(
        CLIENTS,
      ),
    ).toBe(false);
  });

  test('with no roles and no profile, or an unknown legacy role: nothing', () => {
    expect(
      wmsEffectivePermissions({ legacyRole: 'viewer', hasProfile: false, roleCount: 0, granted: [] }).size,
    ).toBe(0);
    expect(
      wmsEffectivePermissions({ legacyRole: 'guest', hasProfile: true, roleCount: 0, granted: [] }).size,
    ).toBe(0);
  });
});

describe('which warehouses', () => {
  test('admin: all, without looking at links', () => {
    expect(wmsWarehouseReach({ legacyRole: 'admin', linkedCount: 2 })).toBe('all');
    expect(wmsWarehouseReach({ legacyRole: 'admin', linkedCount: 0 })).toBe('all');
  });
  test('links: those', () => {
    expect(wmsWarehouseReach({ legacyRole: 'operator', linkedCount: 2 })).toBe('linked');
  });
  test('no links: none, profile or not (F-114)', () => {
    expect(wmsWarehouseReach({ legacyRole: 'operator', linkedCount: 0 })).toBe('none');
    expect(wmsWarehouseReach({ legacyRole: 'manager', linkedCount: 0 })).toBe('none');
  });
});

describe('who may set up the first warehouse', () => {
  const org = { memberRole: 'owner', entitled: true, schemaName: null };

  test('an owner or admin of an entitled org with no warehouse', () => {
    expect(maySetUpWmsWarehouse(org)).toBe(true);
    expect(maySetUpWmsWarehouse({ ...org, memberRole: 'member,admin' })).toBe(true);
  });

  test('a suspension anywhere in the role list blocks owner and admin setup', () => {
    for (const memberRole of [
      'owner, DEACTIVATED:member',
      'deactivated:viewer,admin',
      'billing, Deactivated:member, owner',
    ]) {
      expect(isWmsSetupRole(memberRole)).toBe(false);
      expect(maySetUpWmsWarehouse({ ...org, memberRole })).toBe(false);
    }
  });

  test('not while the plan is view only', () => {
    expect(maySetUpWmsWarehouse({ ...org, viewOnly: true })).toBe(false);
  });

  test('not a member, not without the WMS in the plan, not once a warehouse exists', () => {
    expect(maySetUpWmsWarehouse({ ...org, memberRole: 'member' })).toBe(false);
    expect(maySetUpWmsWarehouse({ ...org, memberRole: 'warehouse,billing' })).toBe(false);
    expect(maySetUpWmsWarehouse({ ...org, entitled: false })).toBe(false);
    expect(maySetUpWmsWarehouse({ ...org, schemaName: 'wms' })).toBe(false);
  });

  test('setup roles read the whole member role string', () => {
    expect(isWmsSetupRole(' admin , billing')).toBe(true);
    expect(isWmsSetupRole('')).toBe(false);
  });
});
