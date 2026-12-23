/** AZ-22: the screen offers as the default role only what the server takes (PERMISSION_REGISTRY.md 5.7). */
import { expect, it } from 'vitest';
import { defaultRoleRefusal } from '@kitstak/db/member-roles';
import { crewAssignments } from '@kitstak/crew-bridge/permissions';
import { defaultRoleChoices } from './permissions';

/** The rule the server runs on save, for the owner of the organization, just signed in. */
const refused = (role: 'supervisor' | ReturnType<typeof defaultRoleChoices>[number]) =>
  defaultRoleRefusal(
    {
      principal: {
        kind: 'session',
        orgId: 'org',
        userId: 'owner',
        assignments: crewAssignments({ role: 'owner', siteIds: null, linkedPersonId: null }),
      },
      appOwner: true,
      orgOwnerOrAdmin: true,
      signedInAt: new Date(),
    },
    {
      app: 'crew',
      permissions: crewAssignments({ role, siteIds: null, linkedPersonId: null }).flatMap(
        (grant) => grant.permissions,
      ),
    },
  )?.code ?? null;

it('offers every default role the server takes, and no other', () => {
  const all = ['supervisor', 'lead', 'viewer', 'none'] as const;
  expect([...defaultRoleChoices('none')].sort()).toEqual(all.filter((role) => refused(role) === null).sort());
});

it('keeps a role saved before the rule in the list, so the screen shows what is set', () => {
  expect(refused('supervisor')).toBe('sensitive_default');
  expect(defaultRoleChoices('supervisor')).toContain('supervisor');
});
