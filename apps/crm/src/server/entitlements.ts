/**
 * CRM-side module entitlement gate (BLUEPRINT.md §3.3), backed by @kitstak/entitlements.
 *
 * `orgCrmAccess` is the one question both choke points ask: `withApi()` (402 envelope)
 * and `getPageOrgMembership()` (redirect to /[orgSlug]/locked). `getModuleAccess` caches
 * `core.entitlements` reads for 60 seconds per process.
 *
 * Allow-all (one rule in every app, see `@kitstak/entitlements` dev.ts): billing is bypassed
 * exactly when `ENTITLEMENTS_DEV_ALLOW_ALL` is `1` or `true` (`isDevAllowAll`). Unset, empty or
 * any other value enforces the gate in every environment, whatever `NODE_ENV` says. Local dev
 * (`deploy/dev/env-init.sh`, .env.example) and the unit tests (vitest.config.mts) set it to 1;
 * otherwise access comes from a free trial, a paid plan (docs/billing) or a manual grant
 * (`pnpm --filter @kitstak/entitlements grant`).
 *
 * Read per call (not cached at import) so tests can toggle the switch.
 */
import { createModuleAccessReader, createSiblingLevelReader } from '@kitstak/entitlements/app-readers';
import { offlineEntitlements } from '@kitstak/entitlements/dev';
import 'server-only';
import {
  entitlementsAllowAll,
  getModuleAccess,
  type EntitlementsDb,
  type Module,
  type ModuleAccess,
  type SiblingLevel,
  type SiblingUse,
} from '@kitstak/entitlements';
import { and, eq } from 'drizzle-orm';
import { entitlements } from '@kitstak/db/schema';
import { db } from '@/server/db';

/**
 * True when billing is bypassed: only when the flag is `1` or `true`, never by default. The one
 * copy in `@kitstak/entitlements` (dev.ts), which the local copy matched for every input.
 */
export { entitlementsAllowAll };

// The shared reader (T-13): offline allow all answers full without a read; a failed read throws.
const readAppAccess = createModuleAccessReader({
  read: (orgId: string, module: Module) =>
    getModuleAccess(db as unknown as EntitlementsDb, orgId, module, module + '.app'),
});

/** Whether the org may use the CRM module (offline allow-all short-circuits to true). */
export async function orgHasCrmModule(orgId: string): Promise<boolean> {
  return (await orgCrmAccess(orgId)) === 'full';
}

/**
 * The org's access level to the CRM (docs/billing/SPEC.md P14): `full`, `read_only` (view only:
 * trial over, payment late, paused, plan ended) or `locked` (not in the plan). Offline allow-all answers
 * `full`. A cached answer that is not `full` is read again, so a payment shows on the next request.
 */
export async function orgCrmAccess(orgId: string): Promise<ModuleAccess> {
  return orgAppAccess(orgId, 'crm');
}

/**
 * The org's CRM access together with when its plan row last changed (a purchase, a renewal, a
 * removal, a grant). The trash asks this before it empties anything (`trashHoldUntil`, SL-5).
 * Offline allow-all answers full with no date. Throws when the read fails; the caller holds.
 */
export async function crmPlanClock(
  orgId: string,
): Promise<{ readonly access: ModuleAccess; readonly planChangedAt: Date | null }> {
  if (offlineEntitlements()) return { access: 'full', planChangedAt: null };
  const access = await orgCrmAccess(orgId);
  const [row] = await db
    .select({ updatedAt: entitlements.updatedAt })
    .from(entitlements)
    .where(and(eq(entitlements.orgId, orgId), eq(entitlements.module, 'crm')))
    .limit(1);
  return { access, planChangedAt: row?.updatedAt ?? null };
}

/** Explicit API requests must distinguish a locked app from a failed billing read. */
export async function orgAppAccess(orgId: string, module: Module): Promise<ModuleAccess> {
  return readAppAccess(orgId, module);
}

export interface OrgModuleFlags {
  readonly crm: boolean;
  readonly wms: boolean;
  readonly projects: boolean;
  readonly pulse: boolean;
  readonly crew: boolean;
  readonly ledger: boolean;
}

export type OrgModuleAccess = Readonly<Record<keyof OrgModuleFlags, ModuleAccess>>;

/**
 * Every KitStak module's access level for the org (the shell: app switcher and sibling panels).
 * Fails closed per module on read errors (`locked`), so a billing hiccup only hides integrations.
 * Stays local (T-13): the other apps read one row of flags and fail whole (`createModuleFlagsReader`
 * in `@kitstak/entitlements/app-readers`); the CRM reads an access level per module and fails per
 * module, and no other app does.
 */
export async function orgModuleAccess(orgId: string): Promise<OrgModuleAccess> {
  if (offlineEntitlements())
    return { crm: 'full', wms: 'full', projects: 'full', pulse: 'full', crew: 'full', ledger: 'full' };
  const read = (module: Module): Promise<ModuleAccess> =>
    orgAppAccess(orgId, module).catch(() => 'locked' as const);
  const [crm, wms, projects, pulse, crew, ledger] = await Promise.all([
    read('crm'),
    read('wms'),
    read('projects'),
    read('pulse'),
    read('crew'),
    read('ledger'),
  ]);
  return { crm, wms, projects, pulse, crew, ledger };
}

/** Every KitStak module's unlock state for the org: full access only (`orgModuleAccess`). */
export async function orgModuleFlags(orgId: string): Promise<OrgModuleFlags> {
  const access = await orgModuleAccess(orgId);
  return {
    crm: access.crm === 'full',
    wms: access.wms === 'full',
    projects: access.projects === 'full',
    pulse: access.pulse === 'full',
    crew: access.crew === 'full',
    ledger: access.ledger === 'full',
  };
}

// getModuleAccess reads a cached answer below full again, so a payment shows on the next request.
const readSiblingLevel = createSiblingLevelReader({
  onReadFailure: 'off',
  access: (orgId, module, capability) =>
    getModuleAccess(db as unknown as EntitlementsDb, orgId, module, capability),
});

/**
 * What the CRM may do with a sibling app's data (CR-4, F-127), the same rule as Projects and
 * Pulse: `read` shows it at full access and read only at view only; `write` (creating tasks,
 * links or jobs in it, stage events and automations that write into it, background scans)
 * needs full access. A locked sibling is `off` for both. Offline allow-all answers `full`; a failed read
 * answers `off`, so a billing hiccup only hides the integration.
 */
export async function orgSiblingLevel(
  orgId: string,
  module: Module,
  use: SiblingUse,
  capability?: string,
): Promise<SiblingLevel> {
  return readSiblingLevel(orgId, module, use, capability);
}
