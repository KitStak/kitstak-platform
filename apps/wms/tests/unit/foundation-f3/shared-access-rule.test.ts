/**
 * The WMS access rule has one owner, `@kitstak/db/wms-access`, which the Portal's WMS tile and Portal
 * search call too (F-126). These tests pin the WMS to it: the catalog it checks against is the
 * package's, and its setup offer is the package's rule, view only included. The behaviour itself is
 * covered by permissions.test.ts, scope.test.ts, session.test.ts and the tenancy tests.
 */
import { describe, expect, it } from 'vitest';
import * as sharedCatalog from '@kitstak/db/wms-permission-catalog';
import { isWmsSetupRole, maySetUpWmsWarehouse } from '@kitstak/db/wms-access';
import * as wmsCatalog from '@/server/auth/permission-catalog';
import { isSetupRole, setupCandidates, type WmsOrgChoice } from '@/server/tenancy/registry';

describe('the WMS reads the shared access rule', () => {
  it('its permission catalog is the shared one, not a copy', () => {
    expect(wmsCatalog.PERMISSION_KEYS).toBe(sharedCatalog.PERMISSION_KEYS);
    expect(wmsCatalog.DEFAULT_ROLE_PERMISSIONS).toBe(sharedCatalog.DEFAULT_ROLE_PERMISSIONS);
    expect(wmsCatalog.SELF_SERVICE_PERMISSIONS).toBe(sharedCatalog.SELF_SERVICE_PERMISSIONS);
  });

  it('its setup role is the shared one', () => {
    expect(isSetupRole).toBe(isWmsSetupRole);
  });

  it('it offers warehouse setup exactly where the shared rule does, never on a view only plan', () => {
    const choices: WmsOrgChoice[] = [];
    let n = 0;
    for (const memberRole of ['owner', 'admin', 'member', 'warehouse,billing', 'member,admin'])
      for (const entitled of [true, false])
        for (const schemaName of [null, 'wms_0123456789abcdef0123456789abcdef'])
          for (const viewOnly of [false, true])
            choices.push({
              orgId: `o${(n += 1)}`,
              name: 'Acme',
              slug: 'acme',
              memberRole,
              entitled,
              schemaName,
              ...(viewOnly ? { viewOnly: true } : {}),
            });
    const offered = setupCandidates(choices);
    expect(offered).toEqual(choices.filter(maySetUpWmsWarehouse));
    expect(offered.length).toBeGreaterThan(0);
    expect(offered.some((choice) => choice.viewOnly)).toBe(false);
  });
});
