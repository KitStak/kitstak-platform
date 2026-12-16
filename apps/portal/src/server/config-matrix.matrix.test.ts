/**
 * The configuration matrix for the Portal (T-07, docs/architecture/CONFIGURATION_MATRIX.md),
 * server layer, with the plan gate on: for every configuration of the release set, the launcher
 * tiles an owner gets (the plan, then each app's own role, as the home page builds them) and the
 * apps the home page search reads, compared with the oracle of `@kitstak/config-matrix`.
 *
 * Runs with `pnpm --filter kitstak-portal test:matrix` against DATABASE_URL.
 */
import { searchModules } from '@/lib/org-permissions';
import * as vitest from 'vitest';
import { MODULES, type Module } from '@kitstak/entitlements';
import {
  appList,
  describeMatrix,
  expectedLauncher,
  expectedSearchSources,
  type MatrixCheck,
} from '@kitstak/config-matrix';

const { getOrgPlan } = await import('@/server/entitlements');
const { usesCoreRoles } = await import('@kitstak/db/member-roles');
const { launcherGrants, readLauncherAppRoles } = await import('@/server/app-access');
const { launcherTiles } = await import('@/lib/launcher-access');

const { getPool } = await import('@/server/db');
const checks: MatrixCheck[] = [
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

await describeMatrix(vitest, { app: 'portal', warehouse: true, checks });
