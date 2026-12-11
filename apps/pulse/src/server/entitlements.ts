/**
 * Pulse module entitlement gate (CRM pattern). Allow-all only when `ENTITLEMENTS_DEV_ALLOW_ALL` is
 * `1` or `true` (`isDevAllowAll`, the one rule in every app); unset or anything else enforces the
 * gate in every environment, whatever `NODE_ENV` says. Access then comes from a free trial, a paid
 * plan (docs/billing) or a manual grant:
 *   pnpm --filter @kitstak/entitlements grant grant <org-slug> pulse
 * Also exposes sibling-module flags for the app switcher and integration feature detection.
 */
import 'server-only';
import {
  entitlementsAllowAll,
  getEntitlements,
  getModuleAccess,
  hasModule,
  isEntitled,
  type EntitlementsDb,
  type Module,
  type ModuleAccess,
} from '@kitstak/entitlements';
import { db } from '@/server/db';
import { asSystem } from '@/server/db/scope';

/**
 * The allow-all rule of `@kitstak/entitlements` (only when the flag is `1` or `true`, never by
 * default), the same copy `@kitstak/pulse-bridge` uses, so the Portal and the other apps never
 * resolve a different Pulse role than Pulse does.
 */
export { entitlementsAllowAll };

const entitlementsDb = (): EntitlementsDb => db as unknown as EntitlementsDb;

/** Whether the org may use KitStak Pulse. */
export async function orgHasPulseModule(orgId: string): Promise<boolean> {
  if (entitlementsAllowAll()) return true;
  return asSystem('entitlement check (core.entitlements)', () => hasModule(entitlementsDb(), orgId, 'pulse'));
}

/**
 * The org's access level to Pulse (docs/billing/SPEC.md P14): `full`, `read_only` (view only:
 * trial over, payment late, paused, plan ended) or `locked` (not in the plan). Allow-all answers
 * `full`. A cached answer that is not `full` is read again, so a payment shows on the next request.
 */
export async function orgPulseAccess(orgId: string): Promise<ModuleAccess> {
  return orgModuleAccess(orgId, 'pulse');
}

/** The org's access level to any module, by the same rule as `orgPulseAccess`. */
export async function orgModuleAccess(orgId: string, module: Module): Promise<ModuleAccess> {
  if (entitlementsAllowAll()) return 'full';
  return asSystem('entitlement check (core.entitlements)', () =>
    getModuleAccess(entitlementsDb(), orgId, module),
  );
}

export type ModuleFlags = Readonly<Record<Module, boolean>>;

/** Every module's entitlement for the org (app switcher + integration UI gating). */
export async function orgModuleFlags(orgId: string): Promise<ModuleFlags> {
  if (entitlementsAllowAll())
    return { crm: true, wms: true, projects: true, pulse: true, crew: true, ledger: true };
  const snapshot = await asSystem('entitlement check (core.entitlements)', () =>
    getEntitlements(entitlementsDb(), orgId),
  );
  return {
    crm: isEntitled(snapshot.crm),
    wms: isEntitled(snapshot.wms),
    projects: isEntitled(snapshot.projects),
    pulse: isEntitled(snapshot.pulse),
    crew: isEntitled(snapshot.crew),
    ledger: isEntitled(snapshot.ledger),
  };
}
