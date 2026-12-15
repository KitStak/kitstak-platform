/**
 * Ledger module entitlement gate (docs/ledger/SPEC.md 3.1, launched 2026-12-02), a copy of Pulse's
 * `orgPulseAccess`. Allow all only when `ENTITLEMENTS_DEV_ALLOW_ALL` is `1` or `true` (`isDevAllowAll`,
 * the one rule in every app); unset or anything else enforces the gate in every environment,
 * whatever `NODE_ENV` says. Access then comes from a free trial, a paid plan (docs/billing) or a
 * manual grant:
 *   pnpm --filter @kitstak/entitlements grant grant <org-slug> ledger
 * Every (app) layout, route handler, server action, public link and cron fan out goes through
 * `orgLedgerAccess` (directly or through `assertPlanAllows` in `src/server/plan-gate.ts`).
 *
 * Also exposes sibling module flags for the app switcher, and `orgSiblingLevel` for what Ledger may do
 * with a sibling app's data (CR-4).
 */
import { offlineEntitlements } from '@kitstak/entitlements/dev';
import 'server-only';
import {
  getEntitlementsFresh,
  moduleAccess,
  disabledFeatures,
  getModuleAccess,
  isDevAllowAll,
  moduleFlags,
  siblingLevel,
  type EntitlementsDb,
  type Module,
  type ModuleAccess,
  type SiblingLevel,
  type SiblingUse,
} from '@kitstak/entitlements';
import { db } from '@/server/db';
import { asSystem } from '@/server/db/scope';

/** True when the gate is bypassed: only when the flag is `1` or `true`, never by default. */
export function entitlementsAllowAll(env: NodeJS.ProcessEnv = process.env): boolean {
  return isDevAllowAll(env);
}

const entitlementsDb = (): EntitlementsDb => db as unknown as EntitlementsDb;

/** Finish the owner read before borrowing a tenant connection, even with one pooled client. */
export function workflowPlans(orgId: string) {
  return asSystem('read plans and switches for the Ledger workflow review', async () => {
    const plans = await getEntitlementsFresh(entitlementsDb(), orgId);
    const off = await disabledFeatures(entitlementsDb(), orgId);
    return (source: 'crew' | 'projects' | 'wms', feature: string) => {
      for (const level of [moduleAccess(plans.ledger), moduleAccess(plans[source])]) {
        if (level !== 'full') return { allow: false, layer: 'entitlement', code: 'plan.' + level } as const;
      }
      if (off.has('ledger.app') || off.has(source + '.app') || off.has(feature))
        return { allow: false, layer: 'configuration', code: 'disabled' } as const;
      return { allow: true } as const;
    };
  });
}

/**
 * The org's access level to Ledger (docs/billing/SPEC.md P14): `full`, `read_only` (view only:
 * trial over, payment late, paused, plan ended) or `locked` (not in the plan). Allow all answers
 * `full`. A cached answer that is not `full` is read again, so a payment shows on the next request.
 * An org with no id is locked.
 */
export async function orgLedgerAccess(
  org: { readonly id: string | null | undefined },
  env: NodeJS.ProcessEnv = process.env,
): Promise<ModuleAccess> {
  if (entitlementsAllowAll(env) && !process.env.VERCEL_ENV && process.env.NODE_ENV !== 'production')
    return 'full';
  if (!org.id) return 'locked';
  const orgId = org.id;
  return asSystem('entitlement check (core.entitlements)', () =>
    getModuleAccess(entitlementsDb(), orgId, 'ledger', 'ledger.app'),
  );
}

export type ModuleFlags = Readonly<Record<Module, boolean>>;

const ALL_OPEN: ModuleFlags = { crm: true, wms: true, projects: true, pulse: true, crew: true, ledger: true };
const ALL_LOCKED: ModuleFlags = {
  crm: false,
  wms: false,
  projects: false,
  pulse: false,
  crew: false,
  ledger: false,
};

/** Every module's entitlement for the org (app switcher). Fails soft to locked rows. */
export async function orgModuleFlags(orgId: string): Promise<ModuleFlags> {
  if (offlineEntitlements()) return ALL_OPEN;
  try {
    return await asSystem('entitlement check (core.entitlements)', () =>
      moduleFlags(entitlementsDb(), orgId),
    );
  } catch (error) {
    console.error('[ledger] module flags read failed', error instanceof Error ? error.message : error);
    return ALL_LOCKED;
  }
}

/**
 * What Ledger may do with a sibling app's data (docs/architecture/CAPABILITY_REGISTRY.md CR-4, F-127):
 * `read` shows it at full access and read only at view only (trial over, payment late, paused);
 * `write` (invoices drafted from it, tasks and links made in it, the Pulse month lock, notes sent to
 * it) needs full access. A locked app is `off` for both. Allow all answers `full`. A failed read is
 * `off`, so a hiccup only hides an integration and Ledger keeps working on its own. Same rule as
 * `orgSiblingLevel` in Projects, Pulse and CRM.
 */
export async function orgSiblingLevel(
  orgId: string,
  module: Module,
  use: SiblingUse,
  capability?: string,
): Promise<SiblingLevel> {
  try {
    return await orgSiblingLevelOrThrow(orgId, module, use, capability);
  } catch (error) {
    console.error('[ledger] sibling access read failed', error instanceof Error ? error.message : error);
    return 'off';
  }
}

/**
 * `orgSiblingLevel` that throws when the entitlement read fails, for a caller that must tell a
 * failed read from a locked app (F-128: a bill save says "try again", not "no warehouse").
 */
export async function orgSiblingLevelOrThrow(
  orgId: string,
  module: Module,
  use: SiblingUse,
  capability?: string,
): Promise<SiblingLevel> {
  if (offlineEntitlements()) return 'full';
  // getModuleAccess reads a cached answer below full again, so a payment shows on the next request.
  const access = await asSystem('entitlement check (core.entitlements)', () =>
    getModuleAccess(entitlementsDb(), orgId, module, capability),
  );
  return siblingLevel(access, use);
}
