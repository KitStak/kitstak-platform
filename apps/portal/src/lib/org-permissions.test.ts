import { expect, it } from 'vitest';
import { canSearch, membershipRoles, orgAllows } from './org-permissions';

it.each(['member,admin', 'admin,member', 'billing, owner', 'guest,admin,guest'])(
  'uses all membership roles for %s',
  (raw) => {
    for (const id of [
      'core.members.update',
      'core.invitations.create',
      'portal.setup.manage',
      'core.api_tokens.manage_all',
    ])
      expect(orgAllows(raw, id)).toBe(true);
  },
);
it.each([
  '',
  'deactivated:member,admin',
  'unknown',
  'constructor',
  'admin,deactivated:owner',
  'DEACTIVATED:member,admin',
  'member, DeActivated:admin',
])('refuses invalid membership %s', (raw) => {
  expect(membershipRoles(raw)).toEqual([]);
  expect(orgAllows(raw, 'portal.setup.manage')).toBe(false);
  expect(canSearch(raw)).toBe(false);
});
it('keeps billing and warehouse grants separate from data roles', () => {
  expect(canSearch('billing')).toBe(false);
  expect(canSearch('billing,warehouse', 'crew')).toBe(true);
  expect(canSearch('warehouse,billing', 'wms')).toBe(true);
  expect(canSearch('warehouse', 'crm')).toBe(false);
  expect(canSearch('billing,member', 'projects')).toBe(true);
  expect(orgAllows('billing,warehouse', 'core.invitations.create')).toBe(false);
});
