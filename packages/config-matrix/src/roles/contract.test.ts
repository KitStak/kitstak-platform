// CFG-10: the role contract is well formed. What each row says is checked against each app's own
// central check in that app's `role-contract.test.ts`; this file only checks the data.
import { describe, expect, it } from 'vitest';
import { appOf, getPermission } from '@kitstak/permissions';
import { MODULES } from '@kitstak/entitlements/modules';
import { PORTAL_SEARCH_CONTRACT, ROLE_CONTRACT } from './contract';
import { ROLE_APPS, type RoleApp } from './types';

/** The roles section 4.1 lists per app. Each needs a row named `<app>/<role>`. */
const REQUIRED: Readonly<Record<RoleApp, readonly string[]>> = {
  portal: ['owner', 'admin', 'member', 'viewer', 'guest', 'warehouse', 'billing'],
  crm: ['owner', 'admin', 'member', 'viewer', 'guest', 'deactivated'],
  wms: ['admin', 'manager', 'operator', 'viewer', 'client'],
  projects: [
    'owner',
    'admin',
    'member',
    'viewer',
    'guest',
    'project-owner',
    'project-editor',
    'project-commenter',
    'project-viewer',
    'private-not-a-member',
  ],
  pulse: ['owner', 'admin', 'manager', 'supervisor', 'viewer', 'none'],
  crew: ['owner', 'admin', 'payroll', 'supervisor', 'lead', 'viewer', 'none', 'warehouse'],
  ledger: ['owner', 'admin', 'bookkeeper', 'approver', 'viewer', 'submitter', 'none'],
};

/** The registry namespaces an app's central check answers. Org permissions are Core ones. */
const NAMESPACES: Readonly<Record<RoleApp, readonly string[]>> = {
  portal: ['core', 'portal'],
  crm: ['crm', 'core'],
  wms: ['wms'],
  projects: ['projects'],
  pulse: ['pulse'],
  crew: ['crew'],
  ledger: ['ledger'],
};

describe('role contract data', () => {
  it('names every row once, as <app>/<name>', () => {
    const ids = ROLE_CONTRACT.map((row) => row.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const row of ROLE_CONTRACT) expect(row.id.startsWith(row.app + '/'), row.id).toBe(true);
  });

  it.each(ROLE_APPS)('%s has a row for every role section 4.1 lists', (app) => {
    const ids = new Set(ROLE_CONTRACT.filter((row) => row.app === app).map((row) => row.id));
    expect(REQUIRED[app].filter((role) => !ids.has(`${app}/${role}`))).toEqual([]);
  });

  it('uses registry ids of the app that answers, each listed once and on one side only', () => {
    for (const row of ROLE_CONTRACT) {
      const listed = [...row.may, ...row.mayNot];
      expect(new Set(listed).size, `${row.id} lists an id twice or on both sides`).toBe(listed.length);
      for (const id of listed) {
        expect(getPermission(id), `${row.id}: ${id} is not in the registry`).toBeDefined();
        expect(NAMESPACES[row.app], `${row.id}: ${id}`).toContain(appOf(id));
      }
    }
  });

  it('never claims to hold less than it lists, and proves something on every row', () => {
    for (const row of ROLE_CONTRACT) {
      expect(row.holds, row.id).toBeGreaterThanOrEqual(row.may.length);
      expect(row.may.length + row.mayNot.length, `${row.id} asserts nothing`).toBeGreaterThan(0);
      expect(row.proves.length, row.id).toBeGreaterThan(10);
    }
  });

  it('is exact outside the large WMS roles: the subject holds what the row lists and nothing else', () => {
    const sampled = ROLE_CONTRACT.filter((row) => row.holds !== row.may.length).map((row) => row.id);
    expect(sampled).toEqual(['wms/admin', 'wms/manager', 'wms/operator', 'wms/viewer']);
  });

  it('keeps a row with nothing held free of anything allowed', () => {
    for (const row of ROLE_CONTRACT) if (row.holds === 0) expect(row.may, row.id).toEqual([]);
  });

  it('tags only the negative and scope cases a role row can stand for', () => {
    const known = ['N-2', 'N-10', 'N-11', 'N-12', 'N-13', 'S-5'];
    const tagged = new Set(ROLE_CONTRACT.flatMap((row) => row.cases ?? []));
    expect([...tagged].filter((id) => !known.includes(id))).toEqual([]);
    expect(known.filter((id) => !tagged.has(id))).toEqual([]);
  });

  it('pins that a person with no role, a suspended membership or an unknown role holds nothing', () => {
    for (const row of ROLE_CONTRACT) {
      const suspended = /deactivated:/.test(row.subject.orgRole);
      const unknown = row.subject.orgRole === 'superuser';
      if (suspended || unknown) expect(row.holds, row.id).toBe(0);
    }
  });

  it('lists portal search sources that are apps, in the order of the module list', () => {
    for (const { orgRole, sources } of PORTAL_SEARCH_CONTRACT)
      expect(
        MODULES.filter((module) => sources.includes(module)),
        orgRole,
      ).toEqual(sources);
  });
});
