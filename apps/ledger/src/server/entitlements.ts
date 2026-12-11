/**
 * Ledger module entitlement gate (docs/ledger/SPEC.md 3.1, launched 2026-12-02), a copy of Pulse's
 * `orgPulseAccess`. `ENTITLEMENTS_DEV_ALLOW_ALL` set: that value wins; unset: allow all everywhere
 * except production. Production fails closed: access comes from a free trial, a paid plan
 * (docs/billing) or a manual grant:
 *   pnpm --filter @kitstak/entitlements grant grant <org-slug> ledger
 * Every (app) layout, route handler, server action, public link and cron fan out goes through
 * `orgLedgerAccess` (directly or through `assertPlanAllows` in `src/server/plan-gate.ts`).
 *
 * Also exposes sibling module flags for the app switcher.
 */
import 'server-only';
import {
  getEntitlements,
  getModuleAccess,
  isDevAllowAll,
  isEntitled,
  type EntitlementsDb,
  type Module,
  type ModuleAccess,
} from '@kitstak/entitlements';
import { db } from '@/server/db';
import { asSystem } from '@/server/db/scope';

export function entitlementsAllowAll(env: NodeJS.ProcessEnv = process.env): boolean {
  const explicit = env.ENTITLEMENTS_DEV_ALLOW_ALL?.trim();
  if (explicit) return isDevAllowAll(env);
  return env.NODE_ENV !== 'production';
}

const entitlementsDb = (): EntitlementsDb => db as unknown as EntitlementsDb;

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
  if (entitlementsAllowAll(env)) return 'full';
  if (!org.id) return 'locked';
  const orgId = org.id;
  return asSystem('entitlement check (core.entitlements)', () =>
    getModuleAccess(entitlementsDb(), orgId, 'ledger'),
  );
}

/**
 * The org's access level to KitStak WMS. Ledger takes warehouse bills in only with `full`: a WMS in
 * view only or not in the plan waits (F-119). Allow all answers `full`. Throws when the read fails,
 * so a caller can tell "not now" from "no".
 */
export async function orgWmsAccess(
  org: { readonly id: string | null | undefined },
  env: NodeJS.ProcessEnv = process.env,
): Promise<ModuleAccess> {
  if (entitlementsAllowAll(env)) return 'full';
  if (!org.id) return 'locked';
  const orgId = org.id;
  return asSystem('entitlement check (core.entitlements)', () =>
    getModuleAccess(entitlementsDb(), orgId, 'wms'),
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
  if (entitlementsAllowAll()) return ALL_OPEN;
  try {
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
  } catch (error) {
    console.error('[ledger] module flags read failed', error instanceof Error ? error.message : error);
    return ALL_LOCKED;
  }
}
