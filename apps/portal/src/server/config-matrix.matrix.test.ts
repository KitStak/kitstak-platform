/**
 * The configuration matrix for the Portal (T-07, docs/architecture/CONFIGURATION_MATRIX.md),
 * server layer, with the plan gate on: for every configuration of the release set, the launcher
 * tiles an owner gets (the plan, then each app's own role, as the home page builds them) and the
 * apps the home page search reads, compared with the oracle of `@kitstak/config-matrix`.
 *
 * Runs with `pnpm --filter kitstak-portal test:matrix` against DATABASE_URL.
 */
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
const { readLauncherAppRoles } = await import('@/server/app-access');
const { launcherTileAccess } = await import('@/lib/launcher-access');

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
      return appList(MODULES.filter((module) => offered(module) && launcherTileAccess(module, roles).opens));
    },
  },
  {
    surface: 'search',
    expected: expectedSearchSources,
    actual: async (org) => {
      // As apps/portal/src/app/api/search/route.ts: the apps handed to runSearch.
      const plan = await getOrgPlan(org.orgId);
      return appList(plan.modules.filter((state) => state.entitled).map((state) => state.module));
    },
  },
];

await describeMatrix(vitest, { app: 'portal', warehouse: true, checks });
