import { disabledFeatures } from '@kitstak/entitlements/read';
/**
 * Crew module entitlement gate (docs/crew/SPEC.md 3.4, launched 2026-12-02), a copy of Pulse's.
 * Allow all only when `ENTITLEMENTS_DEV_ALLOW_ALL` is `1` or `true` (`isDevAllowAll`, the one rule
 * in every app); unset or anything else enforces the gate in every environment, whatever
 * `NODE_ENV` says. Access then comes from a free trial, a paid plan (docs/billing) or a manual
 * grant:
 *   pnpm --filter @kitstak/entitlements grant grant <org-slug> crew
 * `orgCrewAccess` is the one access check in this app; every gate (the (app) layout,
 * `assertPlanAllows`, route handlers, actions, device and agency links) goes through it.
 * Also exposes sibling module flags for the app switcher and the sibling rule (`orgSiblingLevels`).
 */
import { createModuleAccessReader, createModuleFlagsReader } from '@kitstak/entitlements/app-readers';
import { offlineEntitlements } from '@kitstak/entitlements/dev';
import 'server-only';
import {
  entitlementsAllowAll,
  getEntitlements,
  getModuleAccess,
  MODULES,
  moduleFlags,
  moduleAccess,
  siblingLevel,
  type EntitlementsDb,
  type Module,
  type ModuleAccess,
  type SiblingLevel,
  type SiblingUse,
} from '@kitstak/entitlements';
import { db } from '@/server/db';
import { asSystem } from '@/server/db/scope';

export interface AccessOrg {
  readonly id: string;
  readonly slug: string;
}

/**
 * The allow all switch, the same rule every app reads (billing org options use it for seat limits).
 * The one copy in `@kitstak/entitlements` (dev.ts), which the local copy matched for every input.
 */
export { entitlementsAllowAll };

const entitlementsDb = (): EntitlementsDb => db as unknown as EntitlementsDb;

// The shared reader (T-13). The bypass stays Crew's own: the flag comes from the `env` argument,
// production and Vercel from `process.env`, which `offlineEntitlements(env)` would not do.
const readCrewAccess = createModuleAccessReader<[org: AccessOrg, env: NodeJS.ProcessEnv]>({
  bypass: (_org, env) =>
    entitlementsAllowAll(env) && !process.env.VERCEL_ENV && process.env.NODE_ENV !== 'production',
  read: (org) =>
    asSystem(
      'entitlement check (core.entitlements)',
      () => getModuleAccess(entitlementsDb(), org.id, 'crew', 'crew.app'),
      org.id,
    ),
});

/**
 * The org's access level to Crew (docs/billing/SPEC.md P14): `full`, `read_only` (view only: trial
 * over, payment late, paused, plan ended) or `locked` (not in the plan). Allow all answers `full`.
 * A cached answer that is not `full` is read again, so a payment shows on the next request.
 */
export async function orgCrewAccess(
  org: AccessOrg,
  env: NodeJS.ProcessEnv = process.env,
): Promise<ModuleAccess> {
  return readCrewAccess(org, env);
}

export type SiblingFlags = Readonly<Record<Module, boolean>>;

const readSiblingFlags = createModuleFlagsReader({
  onReadFailure: 'locked',
  read: (orgId) =>
    asSystem('entitlement check (core.entitlements)', () => moduleFlags(entitlementsDb(), orgId), orgId),
});

/** Every module's entitlement for the org (app switcher locks). Fails soft to all locked. */
export async function orgSiblingFlags(orgId: string): Promise<SiblingFlags> {
  return readSiblingFlags(orgId);
}

export type SiblingLevels<M extends Module> = Readonly<Record<M, SiblingLevel>>;

/**
 * What Crew may do with sibling apps' data (CR-4, F-127), from one read of the org's entitlement
 * rows (the cached snapshot, as `orgSiblingFlags` reads): `read` shows an app at full access and
 * read only at view only; `write` (syncs into Crew, link pickers, prefill, kiosk job picks) needs
 * full access. Allow all answers `full`. Same rule as `orgSiblingLevels` in Pulse. Throws on a
 * failed read; every caller fails soft to "not connected".
 */
export async function orgSiblingLevels<M extends Module>(
  orgId: string,
  modules: readonly M[],
  use: SiblingUse,
): Promise<SiblingLevels<M>> {
  const features = {
    pulse: 'crew.jobs.from_pulse',
    projects: 'crew.builds.from_projects',
    wms: 'crew.sites.from_wms',
    crm: 'crew.crm.won_deals',
    ledger: 'crew.ledger.agency_check',
  } as const;
  const levels = {} as Record<M, SiblingLevel>;
  if (entitlementsAllowAll()) {
    const disabled = offlineEntitlements()
      ? new Set<string>()
      : await asSystem(
          'entitlement check (core.entitlements)',
          () => disabledFeatures(entitlementsDb(), orgId),
          orgId,
        );
    for (const app of modules) {
      const feature = (features as Partial<Record<Module, string>>)[app];
      levels[app] = disabled.has(app + '.app') || (feature && disabled.has(feature)) ? 'off' : 'full';
    }
    return levels;
  }
  const snapshot = await asSystem(
    'entitlement check (core.entitlements)',
    () => getEntitlements(entitlementsDb(), orgId, features),
    orgId,
  );
  for (const app of modules) levels[app] = siblingLevel(moduleAccess(snapshot[app]), use);
  return levels;
}

/**
 * Every app's plan level for the entity panel resolver (UX-09, T-25), read for this request. Offline
 * entitlements (a local database with no billing rows) read as full, as in the other panel hosts.
 */
export async function orgPanelAccess(orgId: string): Promise<Readonly<Record<Module, ModuleAccess>>> {
  const levels = await Promise.all(
    MODULES.map(
      async (app) =>
        [
          app,
          offlineEntitlements()
            ? 'full'
            : await asSystem(
                'entitlement check (core.entitlements)',
                () => getModuleAccess(entitlementsDb(), orgId, app),
                orgId,
              ),
        ] as const,
    ),
  );
  return Object.fromEntries(levels) as Record<Module, ModuleAccess>;
}
