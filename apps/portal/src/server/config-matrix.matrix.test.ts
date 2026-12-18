/**
 * The configuration matrix for the Portal (T-07, docs/architecture/CONFIGURATION_MATRIX.md),
 * server layer, with the plan gate on: for every configuration of the release set, the launcher
 * tiles, hints and ranked records available to the owner and warehouse members. The records
 * remain linked to their canonical identities as applications are removed and restored.
 *
 * Runs with `pnpm --filter kitstak-portal test:matrix` against DATABASE_URL.
 */
import { searchModules } from '@/lib/org-permissions';
import { CATALOG_QUERY, catalogIntact, seedCatalog, type Catalog } from './__tests__/matrix-catalog';
import * as vitest from 'vitest';
import { MODULES, type Module } from '@kitstak/entitlements';
import {
  appList,
  openApps,
  type MatrixOrg,
  describeMatrix,
  expectedLauncher,
  expectedSearchSources,
  type MatrixCheck,
} from '@kitstak/config-matrix';

const { getOrgPlan } = await import('@/server/entitlements');
const { usesCoreRoles } = await import('@kitstak/db/member-roles');
const { launcherGrants, readLauncherAppRoles } = await import('@/server/app-access');
const { launcherTiles } = await import('@/lib/launcher-access');

const { getSearchHintNames } = await import('@/server/search-hints');
const { portalAllows } = await import('@/server/portal-permissions');
const { WAREHOUSE_ONLY_APPS } = await import('@kitstak/auth/access-control');
const { runSearch } = await import('@/server/search/run');
const { appUrls } = await import('@/server/search/app-urls');
let catalog: Catalog;
const { db, getPool } = await import('@/server/db');
async function matching(org: MatrixOrg, role: string, userId: string, expected: readonly Module[]) {
  const plan = await getOrgPlan(org.orgId);
  const entitled = searchModules(role, plan.modules);
  const { results, failed } = await runSearch({
    ctx: {
      db,
      orgId: org.orgId,
      orgSlug: org.slug,
      userId,
      orgRoleRaw: role,
      query: CATALOG_QUERY,
      appUrl: appUrls(),
    },
    entitled,
    portalGates: new Set(),
  });
  vitest.expect(failed).toEqual([]);
  const actual = results.map((r) => r.app + '/' + r.id).sort();
  const expectedIds = expected.flatMap((app) =>
    catalog.records[app]
      .filter(
        (id) => userId !== catalog.scoped || (id !== catalog.outsideCrew && id !== catalog.outsideProduct),
      )
      .map((id) => app + '/' + id),
  );
  vitest.expect(actual).toEqual(expectedIds.sort());
  return appList(results.map((r) => r.app));
}

const checks: MatrixCheck[] = [
  {
    surface: 'masters.linked',
    expected: () => 'intact',
    actual: async (org) => ((await catalogIntact(getPool(), org, catalog)) ? 'intact' : 'missing'),
  },
  {
    surface: 'search.records',
    expected: expectedSearchSources,
    actual: async (org, states) => {
      const apps = openApps(states);
      await matching(
        org,
        'warehouse',
        catalog.scoped,
        apps.filter((app) => app === 'wms' || app === 'crew'),
      );
      return matching(org, 'owner', org.userId, apps);
    },
  },
  {
    surface: 'search.warehouse-without-profile',
    expected: () => appList([]),
    actual: async (org) => matching(org, 'warehouse', catalog.unassigned, []),
  },
  {
    surface: 'launcher.warehouse-without-profile',
    expected: () => appList([]),
    actual: async (org) => {
      const { modules } = await getOrgPlan(org.orgId);
      const offered = (app: Module) =>
        WAREHOUSE_ONLY_APPS.some((module) => module === app) &&
        modules.some((m) => m.module === app && m.entitled);
      const roles = await readLauncherAppRoles(
        {
          orgId: org.orgId,
          userId: catalog.unassigned,
          roleString: 'warehouse',
          wmsViewOnly: modules.some((m) => m.module === 'wms' && m.plan.access === 'read_only'),
        },
        offered,
      );
      const grants = await launcherGrants(org.orgId, catalog.unassigned, offered);
      const tile = launcherTiles(offered, roles, grants, 'warehouse');
      const hints = await getSearchHintNames(org.orgId, {
        directory: await portalAllows(
          { id: org.orgId, roleString: 'warehouse' },
          catalog.unassigned,
          'core.org.update',
        ),
        pulse: tile('pulse').opens,
      });
      vitest.expect(hints.customers).toEqual([]);
      return appList(MODULES.filter((app) => tile(app).opens));
    },
  },
  {
    surface: 'search.suspended',
    expected: () => appList([]),
    actual: async (org) =>
      appList(searchModules('owner,deactivated:owner', (await getOrgPlan(org.orgId)).modules)),
  },
  {
    surface: 'launcher',
    expected: expectedLauncher,
    actual: async (org) => {
      // As apps/portal/src/app/(app)/page.tsx: offered by the plan, opened by the app's own role.
      const plan = await getOrgPlan(org.orgId);
      const offered = (module: Module) =>
        plan.modules.some((state) => state.module === module && state.entitled);
      const wmsViewOnly = plan.modules.some(
        (state) => state.module === 'wms' && state.plan.access === 'read_only',
      );
      const roles = await readLauncherAppRoles(
        { orgId: org.orgId, userId: org.userId, roleString: 'owner', wmsViewOnly },
        offered,
      );
      const grants = await launcherGrants(org.orgId, org.userId, offered);
      // A missing entry would silently exercise the legacy tile instead of the Core reader.
      for (const app of MODULES) {
        if (offered(app) && usesCoreRoles(app))
          vitest.expect(grants.get(app)?.length, app).toBeGreaterThan(0);
      }
      const tileFor = launcherTiles(offered, roles, grants, 'owner');
      const pulse = tileFor('pulse');
      const hints = await getSearchHintNames(org.orgId, {
        directory: await portalAllows({ id: org.orgId, roleString: 'owner' }, org.userId, 'core.org.update'),
        pulse:
          pulse.opens &&
          pulse.live &&
          (grants.get('pulse')?.some((row) => row.permissions.includes('pulse.workspace.read')) ?? true),
      });
      vitest
        .expect([...hints.customers].sort())
        .toEqual(
          offered('pulse')
            ? ['Other client', 'Zqxnav client', 'Zqxnav customer']
            : ['Other client', 'Zqxnav customer'],
        );
      return appList(MODULES.filter((module) => tileFor(module).opens));
    },
  },
  {
    surface: 'search',
    expected: expectedSearchSources,
    actual: async (org) => {
      // As apps/portal/src/app/api/search/route.ts: the apps handed to runSearch.
      const plan = await getOrgPlan(org.orgId);
      return appList(searchModules('owner', plan.modules));
    },
  },
  {
    surface: 'search.disable-and-restore',
    expected: expectedSearchSources,
    actual: async (org) => {
      const pool = getPool();
      const keys = MODULES.map((m) => m + '.app');
      await pool.query(
        'insert into core.capability_settings(org_id,capability,enabled) select $1, unnest($2::text[]),false',
        [org.orgId, keys],
      );
      try {
        const plan = await getOrgPlan(org.orgId);
        vitest.expect(searchModules('owner', plan.modules)).toEqual([]);
      } finally {
        await pool.query(
          'delete from core.capability_settings where org_id=$1 and capability=any($2::text[])',
          [org.orgId, keys],
        );
      }
      const restored = await getOrgPlan(org.orgId);
      return appList(searchModules('owner', restored.modules));
    },
  },
  {
    surface: 'search.billing-only',
    expected: () => appList([]),
    actual: async (org) => {
      const plan = await getOrgPlan(org.orgId);
      return appList(searchModules('billing', plan.modules));
    },
  },
];

await describeMatrix(vitest, {
  app: 'portal',
  warehouse: true,
  checks,
  setup: async (org) => {
    catalog = await seedCatalog(getPool(), org);
  },
});

vitest.afterAll(async () => {
  if (!catalog) return;
  for (const userId of [catalog.unassigned, catalog.scoped])
    await getPool().query('delete from core."user" where id=$1 and email=$2', [
      userId,
      userId + '@example.test',
    ]);
});
