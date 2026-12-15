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
import { offlineEntitlements } from '@kitstak/entitlements/dev';
import 'server-only';
import {
  getEntitlements,
  getEntitlementsFresh,
  getModuleAccess,
  isDevAllowAll,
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

/** Do not borrow the tenant transaction's connection to check the system plan. */
export async function releasePlanAccess(orgId: string) {
  return asSystem('Crew planning refresh entitlement and configuration', async () => {
    const reader = db as unknown as EntitlementsDb;
    const plans = await getEntitlementsFresh(reader, orgId);
    for (const level of [moduleAccess(plans.crew), moduleAccess(plans.wms)]) {
      if (level !== 'full') return { allow: false, layer: 'entitlement', code: 'plan.' + level } as const;
    }
    const blocked = await disabledFeatures(reader, orgId);
    if (['crew.app', 'wms.app', 'crew.sites.from_wms'].some((k) => blocked.has(k)))
      return { allow: false, layer: 'configuration', code: 'disabled' } as const;
    return { allow: true } as const;
  });
}

/** The allow all switch, the same rule every app reads (billing org options use it for seat limits). */
export function entitlementsAllowAll(env: NodeJS.ProcessEnv = process.env): boolean {
  return isDevAllowAll(env);
}

const entitlementsDb = (): EntitlementsDb => db as unknown as EntitlementsDb;

/**
 * The org's access level to Crew (docs/billing/SPEC.md P14): `full`, `read_only` (view only: trial
 * over, payment late, paused, plan ended) or `locked` (not in the plan). Allow all answers `full`.
 * A cached answer that is not `full` is read again, so a payment shows on the next request.
 */
export async function orgCrewAccess(
  org: AccessOrg,
  env: NodeJS.ProcessEnv = process.env,
): Promise<ModuleAccess> {
  if (entitlementsAllowAll(env) && !process.env.VERCEL_ENV && process.env.NODE_ENV !== 'production')
    return 'full';
  return asSystem('entitlement check (core.entitlements)', () =>
    getModuleAccess(entitlementsDb(), org.id, 'crew', 'crew.app'),
  );
}

export type SiblingFlags = Readonly<Record<Module, boolean>>;

const ALL_OPEN: SiblingFlags = {
  crm: true,
  wms: true,
  projects: true,
  pulse: true,
  crew: true,
  ledger: true,
};
const ALL_LOCKED: SiblingFlags = {
  crm: false,
  wms: false,
  projects: false,
  pulse: false,
  crew: false,
  ledger: false,
};

/** Every module's entitlement for the org (app switcher locks). Fails soft to all locked. */
export async function orgSiblingFlags(orgId: string): Promise<SiblingFlags> {
  if (offlineEntitlements()) return ALL_OPEN;
  try {
    return await asSystem('entitlement check (core.entitlements)', () =>
      moduleFlags(entitlementsDb(), orgId),
    );
  } catch {
    return ALL_LOCKED;
  }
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
      : await asSystem('entitlement check (core.entitlements)', () =>
          disabledFeatures(entitlementsDb(), orgId),
        );
    for (const app of modules) {
      const feature = (features as Partial<Record<Module, string>>)[app];
      levels[app] = disabled.has(app + '.app') || (feature && disabled.has(feature)) ? 'off' : 'full';
    }
    return levels;
  }
  const snapshot = await asSystem('entitlement check (core.entitlements)', () =>
    getEntitlements(entitlementsDb(), orgId, features),
  );
  for (const app of modules) levels[app] = siblingLevel(moduleAccess(snapshot[app]), use);
  return levels;
}
