import { describe, expect, test } from 'vitest';
import { MODULES } from '@kitstak/entitlements';
import {
  NO_APP_ROLES,
  crewShowsWeeksToApprove,
  launcherTileAccess,
  launcherTiles,
  type LauncherAppRoles,
} from './launcher-access';

const roles = (over: Partial<LauncherAppRoles>): LauncherAppRoles => ({ ...NO_APP_ROLES, ...over });
const opens = (access: ReturnType<typeof launcherTileAccess>) => access.opens;

describe('launcherTileAccess', () => {
  test('role none hides the Pulse, Crew and Ledger tiles', () => {
    const none = roles({
      pulse: 'none',
      crew: { role: 'none', siteIds: null, linkedPersonId: null },
      ledger: 'none',
    });
    expect(opens(launcherTileAccess('pulse', none))).toBe(false);
    expect(opens(launcherTileAccess('crew', none))).toBe(false);
    expect(opens(launcherTileAccess('ledger', none))).toBe(false);
  });

  test('a role that was not read hides the tile', () => {
    expect(opens(launcherTileAccess('pulse', NO_APP_ROLES))).toBe(false);
    expect(opens(launcherTileAccess('crew', NO_APP_ROLES))).toBe(false);
    expect(opens(launcherTileAccess('ledger', NO_APP_ROLES))).toBe(false);
  });

  test('any other role opens the app home with its numbers', () => {
    const some = roles({
      pulse: 'viewer',
      crew: { role: 'payroll', siteIds: null, linkedPersonId: null },
      ledger: 'submitter',
    });
    for (const app of ['pulse', 'crew', 'ledger'] as const)
      expect(launcherTileAccess(app, some)).toEqual({ opens: true, path: '/', live: true });
  });

  test('a person linked in Crew with role none opens My work, without numbers', () => {
    const linked = roles({ crew: { role: 'none', siteIds: null, linkedPersonId: 'p1' } });
    expect(launcherTileAccess('crew', linked)).toEqual({ opens: true, path: '/me', live: false });
  });

  test('CRM and Projects have no app role: their tiles stay', () => {
    for (const app of MODULES.filter((m) => m === 'crm' || m === 'projects'))
      expect(launcherTileAccess(app, NO_APP_ROLES)).toEqual({ opens: true, path: '/', live: true });
  });

  test('the WMS opens only when the person may open it', () => {
    expect(opens(launcherTileAccess('wms', roles({ wms: true })))).toBe(true);
    expect(opens(launcherTileAccess('wms', roles({ wms: false })))).toBe(false);
    expect(opens(launcherTileAccess('wms', NO_APP_ROLES))).toBe(false);
  });

  test('Crew numbers are for people who see every site; weeks to approve for approvers', () => {
    const crew = (role: 'lead' | 'supervisor' | 'viewer', siteIds: string[] | null) =>
      roles({ crew: { role, siteIds, linkedPersonId: null } });
    expect(launcherTileAccess('crew', crew('lead', null))).toEqual({ opens: true, path: '/', live: false });
    expect(launcherTileAccess('crew', crew('supervisor', ['s1']))).toEqual({
      opens: true,
      path: '/',
      live: false,
    });
    expect(launcherTileAccess('crew', crew('viewer', null))).toEqual({ opens: true, path: '/', live: true });
    expect(crewShowsWeeksToApprove(crew('viewer', null))).toBe(false);
    expect(crewShowsWeeksToApprove(crew('supervisor', null))).toBe(true);
    expect(crewShowsWeeksToApprove(NO_APP_ROLES)).toBe(false);
  });
});

describe('launcher tiles with Core grants', () => {
  test('an empty Core result hides CRM even when the legacy owner could open it', () => {
    const tile = launcherTiles(() => true, NO_APP_ROLES, new Map([['crm', []]]), 'owner');
    expect(tile('crm')).toEqual({ opens: false });
    expect(tile('projects')).toEqual({ opens: true, path: '/', live: true });
  });

  test('a project restriction disables totals and cannot override the plan', () => {
    const tile = (offered: boolean, project: 'all' | string[]) =>
      launcherTiles(
        () => offered,
        NO_APP_ROLES,
        new Map([
          [
            'projects',
            [
              {
                app: 'projects',
                role: 'projects.owner',
                permissions: ['projects.members.read'],
                scopes: { project },
              },
            ],
          ],
        ]),
        'owner',
      )('projects');
    expect(tile(true, ['one'])).toEqual({ opens: true, path: '/', live: false });
    expect(tile(true, 'all')).toEqual({ opens: true, path: '/', live: true });
    expect(tile(false, 'all')).toEqual({ opens: false });
  });

  test('a linked Crew member keeps only their personal page without a grant', () => {
    const linked = roles({ crew: { role: 'none', siteIds: null, linkedPersonId: 'p1' } });
    expect(launcherTiles(() => true, linked, new Map([['crew', []]]), 'member')('crew')).toEqual({
      opens: true,
      path: '/me',
      live: false,
    });
  });
});
