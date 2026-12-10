/**
 * Crew module entitlement gate (docs/crew/SPEC.md 3.4, launched 2026-12-02), a copy of Pulse's.
 * `ENTITLEMENTS_DEV_ALLOW_ALL` set: that value wins; unset: allow all everywhere except
 * production. Production fails closed: access comes from a free trial, a paid plan (docs/billing)
 * or a manual grant:
 *   pnpm --filter @kitstak/entitlements grant grant <org-slug> crew
 * `orgCrewAccess` is the one access check in this app; every gate (the (app) layout,
 * `assertPlanAllows`, route handlers, actions, device and agency links) goes through it.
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

export interface AccessOrg {
  readonly id: string;
  readonly slug: string;
}

/** The allow all switch, the same rule every app reads (billing org options use it for seat limits). */
export function entitlementsAllowAll(env: NodeJS.ProcessEnv = process.env): boolean {
  const explicit = env.ENTITLEMENTS_DEV_ALLOW_ALL?.trim();
  if (explicit) return isDevAllowAll(env);
  return env.NODE_ENV !== 'production';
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
  if (entitlementsAllowAll(env)) return 'full';
  return asSystem('entitlement check (core.entitlements)', () =>
    getModuleAccess(entitlementsDb(), org.id, 'crew'),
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
  } catch {
    return ALL_LOCKED;
  }
}
