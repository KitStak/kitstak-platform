// PERMISSION_REGISTRY §6. Exercise every ordered pair, including identical and add-on roles.
import { describe, expect, it } from 'vitest';
import {
  assignmentOf,
  authorize,
  effectivePermissions,
  grantRefusal,
  homeApp,
  isSensitive,
  PERMISSIONS,
  templatesOf,
  type Principal,
  type RoleAssignment,
} from '../src';

const session = (...assignments: RoleAssignment[]): Principal => ({
  kind: 'session',
  orgId: 'org',
  userId: 'member',
  assignments,
});

for (const app of ['core', 'crm', 'projects', 'wms', 'pulse', 'crew', 'ledger'] as const) {
  describe(app === 'core' ? 'Portal (Core)' : app, () => {
    const roles = templatesOf(app);
    const rights = PERMISSIONS.filter(
      ({ id }) => id.startsWith(app + '.') || (app === 'core' && id.startsWith('portal.')),
    );
    it('combines every pair of templates without exchanging scopes or dropping field denies', () => {
      expect(roles.length).toBeGreaterThan(1);
      for (const a of roles) {
        const left = assignmentOf(a, { customer: ['left'] });
        for (const b of roles) {
          const right = { ...assignmentOf(b, { customer: ['right'] }), denies: [app + '.cost'] };
          const principal = session(left, right);
          expect(effectivePermissions(principal, app)).toEqual(new Set([...a.permissions, ...b.permissions]));
          const allowed = new Set<string>();
          const leaked: string[] = [];
          for (const { id } of rights) {
            const result = authorize(
              principal,
              id,
              { orgId: 'org', scope: { customer: 'left' } },
              { entitlements: 'gated' },
            );
            if (result.allow) {
              allowed.add(id);
              if (!result.denies.includes(app + '.cost')) leaked.push(id);
            }
          }
          expect(allowed, a.id + ' with ' + b.id).toEqual(new Set(a.permissions));
          expect(leaked).toEqual([]);
        }
      }
    });

    it('never elevates an unassigned or out-of-scope token, or a sibling role', () => {
      const sibling = homeApp(app) === 'crew' ? 'pulse' : 'crew';
      for (const { id } of rights) {
        const role = { app, role: 'custom:fixture', permissions: [id] };
        const ctx = { entitlements: 'gated' } as const;
        const token = { kind: 'token', orgId: 'org', userId: 'member', tokenAllows: [id] } as const;
        expect(authorize({ ...token, assignments: [] }, id, undefined, ctx).allow).toBe(false);
        expect(authorize({ ...token, assignments: [role], tokenAllows: [] }, id, undefined, ctx).allow).toBe(
          false,
        );
        expect(authorize(session({ ...role, app: sibling }), id, undefined, ctx).allow).toBe(false);
        if (isSensitive(id)) {
          const owner = {
            principal: session(role),
            orgOwnerOrAdmin: true,
            appOwner: true,
            freshSession: true,
          };
          expect(grantRefusal(owner, { app, permissions: [id], isDefault: true })?.code).toBe(
            'sensitive_default',
          );
        }
      }
    });
  });
}
