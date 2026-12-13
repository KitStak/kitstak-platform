// T-08: WMS roles as central role assignments. The golden snapshot in @kitstak/permissions pins
// `wmsEffectivePermissions` against the pre-migration rule; this checks the assignments themselves.
import { describe, expect, it } from 'vitest';
import { wmsAssignments, wmsEffectivePermissions } from './wms-access';
import {
  DEFAULT_ROLE_PERMISSIONS,
  PERMISSION_KEYS,
  SELF_SERVICE_PERMISSIONS,
} from './wms-permission-catalog';

describe('WMS roles through the central model', () => {
  it('gives legacy admin the WMS Admin template, everything', () => {
    expect(
      wmsAssignments({ legacyRole: 'admin', hasProfile: false, roleCount: 0, granted: [] }).map(
        (a) => a.role,
      ),
    ).toEqual(['wms.admin']);
    expect(
      wmsEffectivePermissions({ legacyRole: 'admin', hasProfile: false, roleCount: 0, granted: [] }).size,
    ).toBe(PERMISSION_KEYS.length);
  });

  it('falls back to the legacy role template only for a real WMS identity (C1)', () => {
    expect(wmsAssignments({ legacyRole: 'manager', hasProfile: false, roleCount: 0, granted: [] })).toEqual(
      [],
    );
    const manager = wmsEffectivePermissions({
      legacyRole: 'manager',
      hasProfile: true,
      roleCount: 0,
      granted: [],
    });
    expect([...manager].sort()).toEqual([...DEFAULT_ROLE_PERMISSIONS.manager].sort());
  });

  it('unions assigned roles, keeps self service, drops unknown keys and carries restrictions as denies', () => {
    const inputs = {
      legacyRole: 'viewer',
      hasProfile: true,
      roleCount: 2,
      granted: [PERMISSION_KEYS[0]!, null, 'unknown'],
      restrictions: ['carrier_cost'],
    };
    expect([...wmsEffectivePermissions(inputs)].sort()).toEqual(
      [PERMISSION_KEYS[0]!, ...SELF_SERVICE_PERMISSIONS].sort(),
    );
    expect(wmsAssignments(inputs)[0]?.denies).toEqual(['wms.carrier_cost']);
  });
});
