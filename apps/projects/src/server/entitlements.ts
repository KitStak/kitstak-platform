/**
 * Projects module entitlement gate (CRM pattern). Allow-all only when `ENTITLEMENTS_DEV_ALLOW_ALL`
 * is `1` or `true` (`isDevAllowAll`, the one rule in every app); unset or anything else enforces the
 * gate in every environment, whatever `NODE_ENV` says. Access then comes from a free trial, a paid
 * plan (docs/billing) or a manual grant:
 *   pnpm --filter @kitstak/entitlements grant grant <org-slug> projects
 * Also exposes sibling-module flags for the app switcher and integration feature detection.
 */
import { offlineEntitlements } from '@kitstak/entitlements/dev';
import 'server-only';
import {
  getModuleAccess,
  hasModule,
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

/** True when the gate is bypassed: only when the flag is `1` or `true`, never by default. */
export function entitlementsAllowAll(env: NodeJS.ProcessEnv = process.env): boolean {
  return isDevAllowAll(env);
}

const entitlementsDb = (): EntitlementsDb => db as unknown as EntitlementsDb;

/** Whether the org may use KitStak Projects. */
export async function orgHasProjectsModule(orgId: string): Promise<boolean> {
  if (process.env.VERCEL_ENV) return (await orgProjectsAccess(orgId)) === 'full';
  if (entitlementsAllowAll()) return true;
  return hasModule(entitlementsDb(), orgId, 'projects');
}

/**
 * The org's access level to Projects (docs/billing/SPEC.md P14): `full`, `read_only` (view only:
 * trial over, payment late, paused, plan ended) or `locked` (not in the plan). Allow-all answers
 * `full`. A cached answer that is not `full` is read again, so a payment shows on the next request.
 */
export async function orgProjectsAccess(orgId: string): Promise<ModuleAccess> {
  if (offlineEntitlements()) return 'full';
  return getModuleAccess(entitlementsDb(), orgId, 'projects', 'projects.app');
}

export async function projectFeatureEnabled(
  orgId: string,
  feature: 'projects.automations' | 'projects.custom_fields.manage',
): Promise<boolean> {
  if (offlineEntitlements()) return true;
  return (await getModuleAccess(entitlementsDb(), orgId, 'projects', feature)) === 'full';
}

export type ModuleFlags = Readonly<Record<Module, boolean>>;

/** Every module's entitlement for the org (app switcher + integration UI gating). */
export async function orgModuleFlags(orgId: string): Promise<ModuleFlags> {
  if (offlineEntitlements())
    return { crm: true, wms: true, projects: true, pulse: true, crew: true, ledger: true };
  return await moduleFlags(entitlementsDb(), orgId);
}

/**
 * What Projects may do with a sibling app's data (CR-4, F-127): `read` shows it at full access and
 * read only at view only; `write` (creating links, tasks or records from it, and background jobs)
 * needs full access. Allow-all answers `full`.
 */
export async function orgSiblingLevel(
  orgId: string,
  module: Module,
  use: SiblingUse,
  capability?: string,
): Promise<SiblingLevel> {
  if (offlineEntitlements()) return 'full';
  // getModuleAccess reads a cached answer below full again, so a payment shows on the next request.
  return siblingLevel(await getModuleAccess(entitlementsDb(), orgId, module, capability), use);
}
