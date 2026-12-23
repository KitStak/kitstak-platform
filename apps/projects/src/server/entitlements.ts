/**
 * Projects module entitlement gate (CRM pattern). Allow-all only when `ENTITLEMENTS_DEV_ALLOW_ALL`
 * is `1` or `true` (`isDevAllowAll`, the one rule in every app); unset or anything else enforces the
 * gate in every environment, whatever `NODE_ENV` says. Access then comes from a free trial, a paid
 * plan (docs/billing) or a manual grant:
 *   pnpm --filter @kitstak/entitlements grant grant <org-slug> projects
 * Also exposes sibling-module flags for the app switcher and integration feature detection.
 */
import {
  createModuleAccessReader,
  createModuleFlagsReader,
  createSiblingLevelReader,
} from '@kitstak/entitlements/app-readers';
import { offlineEntitlements } from '@kitstak/entitlements/dev';
import 'server-only';
import {
  entitlementsAllowAll,
  getModuleAccess,
  moduleFlags,
  type EntitlementsDb,
  type Module,
  type ModuleAccess,
  type SiblingLevel,
  type SiblingUse,
} from '@kitstak/entitlements';
import { db } from '@/server/db';

/**
 * True when billing is bypassed: only when the flag is `1` or `true`, never by default. The one
 * copy in `@kitstak/entitlements` (dev.ts), which the local copy matched for every input.
 */
export { entitlementsAllowAll };

const entitlementsDb = (): EntitlementsDb => db as unknown as EntitlementsDb;

// The shared reader (T-13): offline allow all answers full without a read; a failed read throws.
const readProjectsAccess = createModuleAccessReader({
  read: (orgId: string) => getModuleAccess(entitlementsDb(), orgId, 'projects', 'projects.app'),
});

/** Whether the org may use KitStak Projects. */
export async function orgHasProjectsModule(orgId: string): Promise<boolean> {
  return (await orgProjectsAccess(orgId)) === 'full';
}

/**
 * The org's access level to Projects (docs/billing/SPEC.md P14): `full`, `read_only` (view only:
 * trial over, payment late, paused, plan ended) or `locked` (not in the plan). Offline allow-all answers
 * `full`. A cached answer that is not `full` is read again, so a payment shows on the next request.
 */
export async function orgProjectsAccess(orgId: string): Promise<ModuleAccess> {
  return readProjectsAccess(orgId);
}

export async function projectFeatureEnabled(
  orgId: string,
  feature: 'projects.automations' | 'projects.custom_fields.manage',
): Promise<boolean> {
  if (offlineEntitlements()) return true;
  return (await getModuleAccess(entitlementsDb(), orgId, 'projects', feature)) === 'full';
}

// A failed read throws here (Crew and Ledger answer locked instead): kept as it was.
const readModuleFlags = createModuleFlagsReader({
  onReadFailure: 'throw',
  read: (orgId) => moduleFlags(entitlementsDb(), orgId),
});
// getModuleAccess reads a cached answer below full again, so a payment shows on the next request.
const readSiblingLevel = createSiblingLevelReader({
  onReadFailure: 'throw',
  access: (orgId, module, capability) => getModuleAccess(entitlementsDb(), orgId, module, capability),
});

export type ModuleFlags = Readonly<Record<Module, boolean>>;

/** Every module's entitlement for the org (app switcher + integration UI gating). */
export async function orgModuleFlags(orgId: string): Promise<ModuleFlags> {
  return readModuleFlags(orgId);
}

/**
 * What Projects may do with a sibling app's data (CR-4, F-127): `read` shows it at full access and
 * read only at view only; `write` (creating links, tasks or records from it, and background jobs)
 * needs full access. Offline allow-all answers `full`.
 */
export async function orgSiblingLevel(
  orgId: string,
  module: Module,
  use: SiblingUse,
  capability?: string,
): Promise<SiblingLevel> {
  return readSiblingLevel(orgId, module, use, capability);
}
