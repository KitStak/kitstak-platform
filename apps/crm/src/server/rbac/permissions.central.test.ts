// T-08: CRM's role table comes from the central `crm.<role>` and `core.<role>` templates, and `withApi`'s check
// goes through `authorize()`. Both must give each role exactly the permissions it had; the golden snapshot in
// @kitstak/permissions pins `permissionsFor` against the pre-migration table.
import { describe, expect, it } from 'vitest';
import { crmAllows } from './authorize';
import { ORG_ROLES, PERMISSIONS, hasPermission, parseRoles, permissionIds } from './permissions';

const reader = { orgId: 'org', userId: 'user' };

describe('CRM roles through the central model', () => {
  it.each(['owner', 'admin', 'member', 'viewer', 'guest', 'member,admin', 'guest,viewer', '', 'unknown'])(
    'roles "%s": authorize allows exactly what the role table holds',
    (raw) => {
      const roles = parseRoles(raw);
      for (const permission of PERMISSIONS)
        expect(crmAllows(reader, roles, permission), permission).toBe(hasPermission(roles, permission));
    },
  );

  it('names every CRM permission in the registry, team:write as three organization permissions', () => {
    for (const permission of PERMISSIONS) expect(permissionIds(permission).length).toBeGreaterThan(0);
    expect(permissionIds('team:write')).toEqual([
      'core.teams.create',
      'core.teams.update',
      'core.teams.delete',
    ]);
  });

  it('keeps the owner only organization permissions with the owner', () => {
    for (const role of ORG_ROLES) {
      expect(hasPermission(role, 'org:delete')).toBe(role === 'owner');
      expect(hasPermission(role, 'org:billing')).toBe(role === 'owner');
    }
  });
});
