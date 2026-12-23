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
import {
  createModuleAccessReader,
  createModuleFlagsReader,
  createSiblingLevelReader,
} from '@kitstak/entitlements/app-readers';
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
import { asSystem } from '@/server/db/scope';

/**
 * True when the gate is bypassed: only when the flag is `1` or `true`, never by default. The one
 * copy in `@kitstak/entitlements` (dev.ts), which the local copy matched for every input.
 */
export { entitlementsAllowAll };

const entitlementsDb = (): EntitlementsDb => db as unknown as EntitlementsDb;

type LedgerOrg = { readonly id: string | null | undefined };

// The shared reader (T-13). The bypass stays Ledger's own: the flag comes from the `env` argument,
// production and Vercel from `process.env`, which `offlineEntitlements(env)` would not do. The org
// with no id is asked inside the read, so it comes after the bypass, as it always did.
const readLedgerAccess = createModuleAccessReader<[org: LedgerOrg, env: NodeJS.ProcessEnv]>({
  bypass: (_org, env) =>
    entitlementsAllowAll(env) && !process.env.VERCEL_ENV && process.env.NODE_ENV !== 'production',
  read: async (org) => {
    if (!org.id) return 'locked';
    const orgId = org.id;
    return asSystem(
      'entitlement check (core.entitlements)',
      () => getModuleAccess(entitlementsDb(), orgId, 'ledger', 'ledger.app'),
      orgId,
    );
  },
});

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
  return readLedgerAccess(org, env);
}

export type ModuleFlags = Readonly<Record<Module, boolean>>;

const readModuleFlags = createModuleFlagsReader({
  onReadFailure: 'locked',
  onError: (error) =>
    console.error('[ledger] module flags read failed', error instanceof Error ? error.message : error),
  read: (orgId) =>
    asSystem('entitlement check (core.entitlements)', () => moduleFlags(entitlementsDb(), orgId), orgId),
});

/** Every module's entitlement for the org (app switcher). Fails soft to locked rows. */
export async function orgModuleFlags(orgId: string): Promise<ModuleFlags> {
  return readModuleFlags(orgId);
}

// getModuleAccess reads a cached answer below full again, so a payment shows on the next request.
const readSiblingAccess = (orgId: string, module: Module, capability?: string): Promise<ModuleAccess> =>
  asSystem(
    'entitlement check (core.entitlements)',
    () => getModuleAccess(entitlementsDb(), orgId, module, capability),
    orgId,
  );
const siblingLevelOrOff = createSiblingLevelReader({
  access: readSiblingAccess,
  onReadFailure: 'off',
  onError: (error) =>
    console.error('[ledger] sibling access read failed', error instanceof Error ? error.message : error),
});
const siblingLevelOrThrow = createSiblingLevelReader({ access: readSiblingAccess, onReadFailure: 'throw' });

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
  return siblingLevelOrOff(orgId, module, use, capability);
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
  return siblingLevelOrThrow(orgId, module, use, capability);
}
