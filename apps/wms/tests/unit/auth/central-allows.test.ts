// T-08: the WMS route and page gates go through `authorize()` and answer exactly what the permission set holds.
import { describe, expect, it } from 'vitest';
import { wmsAssignments, wmsEffectivePermissions } from '@kitstak/db/wms-access';
import { PERMISSION_KEYS } from '@kitstak/db/wms-permission-catalog';
import { allows } from '@/server/auth/permissions';

describe('WMS gate through the central model', () => {
  it.each(['admin', 'manager', 'operator', 'viewer', 'unknown'])(
    'legacy %s: authorize agrees with the permission set',
    (legacyRole) => {
      const inputs = { legacyRole, hasProfile: true, roleCount: 0, granted: [] };
      const subject = { permissions: wmsEffectivePermissions(inputs), assignments: wmsAssignments(inputs) };
      for (const key of PERMISSION_KEYS)
        expect(allows(subject, [key]), key).toBe(subject.permissions.has(key));
    },
  );

  it('refuses everything to a person with no assignments, and unknown keys always', () => {
    expect(allows({ permissions: new Set(), assignments: [] }, [PERMISSION_KEYS[0]!])).toBe(false);
    const admin = wmsAssignments({ legacyRole: 'admin', hasProfile: true, roleCount: 0, granted: [] });
    expect(allows({ permissions: new Set(), assignments: admin }, ['not.a.key'])).toBe(false);
  });
});
