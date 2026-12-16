import { describe, expect, it } from 'vitest';
import { crewAllows } from '@kitstak/crew-bridge/authorize';
import { canManageOwnRecord, SYSTEM_ACCESS } from './access';
import { crewAssignments } from '@kitstak/crew-bridge/permissions';
import { crewAtSite, crewForAction, projectCrewAccess, seesSite } from '@kitstak/crew-bridge';

const user = { orgId: 'org', userId: 'user' };
const legacy = { ...SYSTEM_ACCESS, role: 'supervisor' as const, siteIds: ['north'] };
const supervisor = {
  app: 'crew' as const,
  role: 'crew.supervisor',
  permissions: ['crew.punches.edit', 'crew.people.read_private'],
  scopes: { site: ['north'] },
};
describe('Crew Core assignment projection', () => {
  it('keeps permissions with their sites, retains denies from all roles and drops revoked authority', () => {
    const access = projectCrewAccess(legacy, [
      supervisor,
      {
        ...supervisor,
        role: 'custom:x',
        scopes: { site: ['south'] },
        permissions: ['crew.pay.read'],
        denies: ['crew.private'],
      },
    ]);
    expect(crewAllows(user, access, 'punch:edit')).toBe(true);
    expect(access.canSeePay).toBe(false);
    expect(access.canSeePrivate).toBe(false);
    expect(crewAllows(user, access, 'person:private_read')).toBe(false);
    const revoked = projectCrewAccess(SYSTEM_ACCESS, []);
    expect(revoked.role).toBe('none');
    expect(crewAllows(user, revoked, 'punch:edit')).toBe(false);
  });
  it('uses the current Core sites even when a stale local viewer or owner has no sites', () => {
    for (const role of ['viewer', 'owner'] as const) {
      const access = projectCrewAccess({ ...SYSTEM_ACCESS, role }, [supervisor]);
      expect(access.role).toBe('supervisor');
      expect(access.siteIds).toEqual(['north']);
      expect(crewAllows(user, access, 'punch:edit')).toBe(true);
    }
    expect(crewAllows(user, projectCrewAccess(legacy, [{ ...supervisor, scopes: {} }]), 'punch:edit')).toBe(
      false,
    );
  });
});

it('preserves site-independent self access only for a current linked person', () => {
  const self = {
    app: 'crew' as const,
    role: 'crew.linked_person',
    permissions: ['crew.self.read', 'crew.pay.read'],
  };
  expect(crewAllows(user, projectCrewAccess({ ...legacy, linkedPersonId: 'new' }, []), 'self:read')).toBe(
    true,
  );
  const linked = projectCrewAccess({ ...legacy, linkedPersonId: 'person' }, [self]);
  expect(crewAllows(user, linked, 'self:read')).toBe(true);
  expect(linked.canSeePay).toBe(false);
  expect(crewAllows(user, projectCrewAccess(legacy, [self]), 'self:read')).toBe(false);
});

it('keeps a custom-only site filter, joining equal actions but never unrelated grants', () => {
  const read = {
    app: 'crew',
    role: 'custom:r',
    permissions: ['crew.workspace.read'],
    scopes: { site: ['a'] },
  } as const;
  const access = projectCrewAccess(SYSTEM_ACCESS, [
    read,
    {
      ...read,
      role: 'custom:x',
      permissions: ['crew.workspace.read', 'crew.pay.read'],
      scopes: { site: ['b'] },
    },
  ]);
  expect(access.siteIds).toEqual(['a', 'b']);
  expect(crewAllows(user, access, 'crew:read')).toBe(true);
  expect(access.canSeePay).toBe(false);
  expect(crewAllows(user, access, 'roles:manage')).toBe(false);
});

it.each(['lead', 'viewer'])(
  'enforces the current sites of a %s even with an additional edit grant',
  (role) => {
    const scoped = { ...supervisor, role: 'crew.' + role, permissions: ['crew.workspace.read'] };
    const access = projectCrewAccess({ ...SYSTEM_ACCESS, linkedPersonId: 'lead' }, [
      scoped,
      { ...supervisor, role: 'custom:edit' },
    ]);
    expect(access.role).toBe(role);
    expect(crewAllows(user, access, 'crew:read')).toBe(true);
    expect(crewAllows(user, access, 'punch:edit')).toBe(true);
    expect(seesSite(access, 'north')).toBe(true);
    expect(seesSite(access, 'south')).toBe(false);
  },
);

it.each(['supervisor', 'admin', 'payroll'] as const)(
  'unions mixed %s and viewer reads while binding actions to their own sites',
  (role) => {
    const grant = (role: typeof legacy.role | 'viewer' | 'admin' | 'payroll', site: string) => ({
      ...crewAssignments({ role, siteIds: null, linkedPersonId: null })[0]!,
      scopes: { site: [site] },
    });
    const access = projectCrewAccess(SYSTEM_ACCESS, [grant('viewer', 'south'), grant(role, 'north')]);
    expect(access.siteIds).toEqual(['south', 'north']);
    expect(crewAllows(user, access, 'crew:read')).toBe(true);
    expect(crewAllows(user, access, 'punch:edit')).toBe(false);
    const edit = crewForAction(access, 'punch:edit');
    expect(edit.siteIds).toEqual(['north']);
    expect(crewAllows(user, edit, 'punch:edit')).toBe(true);
    expect(crewAtSite(access, 'north').canSeePrivate).toBe(true);
    expect(crewAtSite(access, 'south').canSeePrivate).toBe(false);
    expect(crewAtSite(access, 'south').canSeePay).toBe(false);
    expect(crewAtSite(access, 'north').canSeePay).toBe(role !== 'supervisor');
    expect(crewAllows(user, edit, 'roles:manage')).toBe(false);
  },
);

it('keeps mixed lead restrictions on only the sites without a separate workspace grant', () => {
  const access = projectCrewAccess(SYSTEM_ACCESS, [
    { ...supervisor, permissions: ['crew.workspace.read', 'crew.people.manage'] },
    { ...supervisor, role: 'crew.lead', permissions: ['crew.workspace.read'], scopes: { site: ['south'] } },
  ]);
  expect(access.siteIds).toEqual(['north', 'south']);
  expect(access.independentSites).toEqual(['north']);
  expect(crewAtSite(access, 'north').role).toBe('supervisor');
  expect(crewAtSite(access, 'south').role).toBe('lead');
  expect(crewForAction(access, 'person:manage').siteIds).toEqual(['north']);
});

it('T-08 requires the elevated template itself to authorize the action at every affected site', () => {
  const local = {
    ...supervisor,
    role: 'custom:review',
    permissions: ['crew.punches.edit', 'crew.time_off.decide'],
  };
  for (const role of ['crew.admin', 'crew.payroll', 'crew.owner']) {
    const elevated = { ...local, role };
    const linked = { ...SYSTEM_ACCESS, linkedPersonId: 'self' };
    const mixed = projectCrewAccess(linked, [
      local,
      { ...elevated, permissions: ['crew.time_off.decide'] },
      { ...elevated, scopes: { site: ['south'] } },
    ]);
    expect(canManageOwnRecord(mixed, 'punch:edit', 'north')).toBe(false);
    expect(canManageOwnRecord(mixed, 'punch:edit', 'south', 'north')).toBe(false);
    expect(canManageOwnRecord(mixed, 'punch:edit', 'south')).toBe(true);
    expect(canManageOwnRecord(mixed, 'timeoff:decide', 'north')).toBe(true);
  }
});
