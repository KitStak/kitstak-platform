// T-08: CRM's role table comes from the central `crm.<role>` and `core.<role>` templates, and `withApi`'s check
// goes through `authorize()`. Both must give each role exactly the permissions it had; the golden snapshot in
// @kitstak/permissions pins `permissionsFor` against the pre-migration table.
import { describe, expect, it } from 'vitest';
import { adminMay, crmAllows, type AdminRight } from './authorize';
import { ORG_ROLES, PERMISSIONS, parseRoles, permissionIds, permissionsFor } from './permissions';

const reader = { orgId: 'org', userId: 'user' };

describe('CRM roles through the central model', () => {
  it.each(['owner', 'admin', 'member', 'viewer', 'guest', 'member,admin', 'guest,viewer', '', 'unknown'])(
    'roles "%s": authorize allows exactly what the role table holds',
    (raw) => {
      const roles = parseRoles(raw);
      for (const permission of PERMISSIONS)
        expect(crmAllows(reader, roles, permission), permission).toBe(
          permissionsFor(roles).includes(permission),
        );
    },
  );

  // AZ-21: these were `isOrgAdmin`, a compare with the role names owner and admin.
  const ADMIN_RIGHTS: readonly AdminRight[] = [
    'crm.boards.read_all',
    'crm.trash.purge',
    'crm.api_tokens.read_all',
    'crm.updates.moderate',
    'crm.audit.read',
    'core.org.update',
    'core.teams.update',
    'core.billing.start_trial',
  ];
  it.each(['owner', 'admin', 'member', 'viewer', 'guest', 'member,admin', 'guest,viewer', '', 'unknown'])(
    'roles "%s": an admin right goes to an owner or admin and to nobody else',
    (raw) => {
      const roles = parseRoles(raw);
      const before = roles.includes('owner') || roles.includes('admin');
      for (const right of ADMIN_RIGHTS)
        for (const userId of ['user', null])
          expect(adminMay({ orgId: 'org', userId, roles }, right), right).toBe(before);
    },
  );

  it('only the owner names billing managers', () => {
    for (const role of ORG_ROLES)
      expect(adminMay({ orgId: 'org', userId: 'user', roles: [role] }, 'core.billing.assign_managers')).toBe(
        role === 'owner',
      );
  });

  it('gives no admin right for the grants of a custom role', () => {
    const custom = { app: 'crm', role: 'custom:1', permissions: ['crm.boards.read_all'], scopes: {} };
    const ctx = { orgId: 'org', userId: 'user', roles: parseRoles('guest'), assignments: [custom] };
    expect(adminMay(ctx, 'crm.boards.read_all')).toBe(false);
  });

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
      expect(permissionsFor([role]).includes('org:delete')).toBe(role === 'owner');
      expect(permissionsFor([role]).includes('org:billing')).toBe(role === 'owner');
    }
  });
});
