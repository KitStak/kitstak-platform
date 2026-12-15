import { disabledFeatures } from '@kitstak/entitlements/read';
/**
 * Pulse module entitlement gate (CRM pattern). Allow-all only when `ENTITLEMENTS_DEV_ALLOW_ALL` is
 * `1` or `true` (`isDevAllowAll`, the one rule in every app); unset or anything else enforces the
 * gate in every environment, whatever `NODE_ENV` says. Access then comes from a free trial, a paid
 * plan (docs/billing) or a manual grant:
 *   pnpm --filter @kitstak/entitlements grant grant <org-slug> pulse
 * Also exposes sibling-module flags for the app switcher and integration feature detection.
 */
import { offlineEntitlements } from '@kitstak/entitlements/dev';
import 'server-only';
import {
  entitlementsAllowAll,
  getEntitlements,
  getEntitlementsFresh,
  getModuleAccess,
  hasModule,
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

/**
 * The allow-all rule of `@kitstak/entitlements` (only when the flag is `1` or `true`, never by
 * default), the same copy `@kitstak/pulse-bridge` uses, so the Portal and the other apps never
 * resolve a different Pulse role than Pulse does.
 */
export { entitlementsAllowAll };

/** Fresh system-sync checks, independent of the interactive session cache. */
export async function workflowAccess(
  orgId: string,
  source: 'wms' | 'crew' | 'ledger' | 'projects',
  feature: string,
) {
  return asSystem('read current plan and switches for a Pulse sync notification', async () => {
    const plans = await getEntitlementsFresh(entitlementsDb(), orgId);
    for (const level of [moduleAccess(plans.pulse), moduleAccess(plans[source])]) {
      if (level !== 'full') return { allow: false, layer: 'entitlement', code: 'plan.' + level } as const;
    }
    const disabled = await disabledFeatures(entitlementsDb(), orgId);
    if (['pulse.app', source + '.app', feature].some((key) => disabled.has(key)))
      return { allow: false, layer: 'configuration', code: 'disabled' } as const;
    return { allow: true } as const;
  });
}

const entitlementsDb = (): EntitlementsDb => db as unknown as EntitlementsDb;

/** Whether the org may use KitStak Pulse. */
export async function orgHasPulseModule(orgId: string): Promise<boolean> {
  if (process.env.VERCEL_ENV) return (await orgPulseAccess(orgId)) === 'full';
  if (entitlementsAllowAll()) return true;
  return asSystem('entitlement check (core.entitlements)', () => hasModule(entitlementsDb(), orgId, 'pulse'));
}

/**
 * The org's access level to Pulse (docs/billing/SPEC.md P14): `full`, `read_only` (view only:
 * trial over, payment late, paused, plan ended) or `locked` (not in the plan). Allow-all answers
 * `full`. A cached answer that is not `full` is read again, so a payment shows on the next request.
 */
export async function orgPulseAccess(orgId: string): Promise<ModuleAccess> {
  return orgModuleAccess(orgId, 'pulse', 'pulse.app');
}

/** The org's access level to any module, by the same rule as `orgPulseAccess`. */
export async function orgModuleAccess(
  orgId: string,
  module: Module,
  capability?: string,
): Promise<ModuleAccess> {
  if (offlineEntitlements()) return 'full';
  return asSystem('entitlement check (core.entitlements)', () =>
    getModuleAccess(entitlementsDb(), orgId, module, capability),
  );
}

export type ModuleFlags = Readonly<Record<Module, boolean>>;

/** Every module's entitlement for the org (app switcher + integration UI gating). */
export async function orgModuleFlags(orgId: string): Promise<ModuleFlags> {
  if (offlineEntitlements())
    return { crm: true, wms: true, projects: true, pulse: true, crew: true, ledger: true };
  return await asSystem('entitlement check (core.entitlements)', () => moduleFlags(entitlementsDb(), orgId));
}

/**
 * What Pulse may do with a sibling app's data (CR-4, F-127): `read` shows it at full access and
 * read only at view only; `write` (links, job sources, syncs and anything that writes from it) and
 * `closes_fallback` (Crew hours closing manual punches, Ledger closing repeating costs) need full
 * access. Allow-all answers `full`. Same rule as `orgSiblingLevel` in Projects.
 */
export async function orgSiblingLevel(
  orgId: string,
  module: Module,
  use: SiblingUse,
  capability?: string,
): Promise<SiblingLevel> {
  if (offlineEntitlements()) return 'full';
  // orgModuleAccess reads a cached answer below full again, so a payment shows on the next request.
  return siblingLevel(await orgModuleAccess(orgId, module, capability), use);
}

export type SiblingLevels<M extends Module> = Readonly<Record<M, SiblingLevel>>;

/**
 * `orgSiblingLevel` for several apps from one read of the org's entitlement rows, for the shell,
 * `/me` and every reader that asks which apps it may use. It reads the cached snapshot, as
 * `orgModuleFlags` always did, so asking costs no more than before. `recheck` reads the rows again
 * when an app is below full access, for a write that must not act on a stale answer.
 */
export async function orgSiblingLevels<M extends Module>(
  orgId: string,
  modules: readonly M[],
  use: SiblingUse,
  options: { readonly recheck?: boolean } = {},
): Promise<SiblingLevels<M>> {
  const features = {
    crm: 'pulse.crm.deals',
    wms: 'pulse.wms.jobs',
    projects: 'pulse.projects.time',
    ledger: 'pulse.ledger.feed',
  } as const;
  const levels = {} as Record<M, SiblingLevel>;
  if (entitlementsAllowAll()) {
    const disabled = offlineEntitlements()
      ? new Set<string>()
      : await asSystem('entitlement check (core.entitlements)', () =>
          disabledFeatures(entitlementsDb(), orgId),
        );
    for (const app of modules) {
      const feature = (features as Partial<Record<Module, string>>)[app];
      levels[app] = disabled.has(app + '.app') || (feature && disabled.has(feature)) ? 'off' : 'full';
    }
    return levels;
  }
  let snapshot = await asSystem('entitlement check (core.entitlements)', () =>
    getEntitlements(entitlementsDb(), orgId, features),
  );
  if (options.recheck && modules.some((app) => moduleAccess(snapshot[app]) !== 'full'))
    snapshot = await asSystem('entitlement check (core.entitlements)', () =>
      getEntitlementsFresh(entitlementsDb(), orgId, features),
    );
  for (const app of modules) levels[app] = siblingLevel(moduleAccess(snapshot[app]), use);
  return levels;
}
