/**
 * WMS-side module entitlement gate (BLUEPRINT.md §3.3), backed by @kitstak/entitlements.
 *
 * One separate warehouse per organization: the gate asks
 * `wmsAccessForOrg(db, orgId)` for the org a request works in (resolved with the session,
 * src/server/tenancy), which itself caches `core.entitlements` reads for 60 seconds per
 * process.
 *
 * Allow-all (one rule in every app, see `@kitstak/entitlements` dev.ts): billing is bypassed
 * exactly when `ENTITLEMENTS_DEV_ALLOW_ALL` is `1` or `true` (`isDevAllowAll`). Unset, empty or
 * any other value enforces the gate in every environment, whatever `NODE_ENV` says. Local dev
 * (`deploy/dev/env-init.sh`, .env.example) and the unit tests (vitest.config.ts) set it to 1;
 * otherwise access comes from a free trial, a paid plan (docs/billing) or a manual grant
 * (`pnpm --filter @kitstak/entitlements grant`).
 *
 * Three levels of access (docs/billing/SPEC.md P14): `full`, `read_only` (view only: trial
 * over, payment late, paused, plan ended) and `locked` (WMS is not in the plan). View only is
 * never a wall: pages open and read, exports work, and every change is refused here.
 */
import { createModuleAccessReader } from '@kitstak/entitlements/app-readers';
import { offlineEntitlements } from '@kitstak/entitlements/dev';
import { providerFor, WMS_APP, WMS_PROVIDERS } from '@kitstak/capabilities/registry';
import {
  entitlementsAllowAll,
  getModuleAccess,
  siblingLevel,
  type EntitlementsDb,
  type Module,
  type ModuleAccess,
  type SiblingLevel,
  type SiblingUse,
} from '@kitstak/entitlements';
import type { AppDb } from '@/server/api/db';
import { AppError } from '@/server/api/errors';

/**
 * Pipeline paths that must answer even for an unentitled install: health probes,
 * the scheduler tick (token-authenticated) and first-run bootstrap.
 */
const EXEMPT_PATHS: ReadonlySet<string> = new Set(['/api/health', '/api/cron/tick', '/api/admin/bootstrap']);

/**
 * True when billing is bypassed: only when the flag is `1` or `true`, never by default. The one
 * copy in `@kitstak/entitlements` (dev.ts), which the local copy matched for every input.
 */
export { entitlementsAllowAll };

// The shared reader (T-13): offline allow all answers full without a read; a failed read throws.
const readWmsAccess = createModuleAccessReader({
  read: (db: AppDb, orgId: string) => getModuleAccess(db as unknown as EntitlementsDb, orgId, 'wms', WMS_APP),
});

/** Whether an organization has FULL access to the WMS module (offline allow-all short-circuits to true). */
export async function wmsModuleEntitledForOrg(db: AppDb, orgId: string): Promise<boolean> {
  return (await wmsAccessForOrg(db, orgId)) === 'full';
}

/**
 * The org's access level to the WMS. Offline allow-all answers `full`. A cached answer that is not
 * `full` is read again, so a payment or a new trial shows on the next request.
 */
export async function wmsAccessForOrg(db: AppDb, orgId: string): Promise<ModuleAccess> {
  return readWmsAccess(db, orgId);
}

/**
 * The org's access level to a sibling app (CRM, Projects, Pulse, Crew, Ledger). Offline allow-all answers
 * `full`. A failed read answers `locked`, so a sibling never shows or takes a write on an error.
 * Transactional publishers use `throw` so a failed check cannot silently lose a delivery.
 * `db` is any handle that reaches `core.entitlements` (the warehouse handle or the platform one).
 */
export async function siblingAccessForOrg(
  db: unknown,
  orgId: string,
  module: Module,
  capability?: string,
  onFailure: 'lock' | 'throw' = 'lock',
): Promise<ModuleAccess> {
  if (offlineEntitlements()) return 'full';
  try {
    // getModuleAccess reads a cached answer below full again, so a payment shows on the next request.
    return await getModuleAccess(db as EntitlementsDb, orgId, module, capability);
  } catch (error) {
    if (onFailure === 'throw') throw error;
    return 'locked';
  }
}

/**
 * What the WMS may do with a sibling app's data (CR-4, F-127): `read` shows it at full access and
 * read only at view only; `write` (links, tasks, pickers and prefill from it) needs full access; a
 * locked sibling is off for both. The rule itself is `siblingLevel` in `@kitstak/entitlements`.
 */
export async function wmsSiblingLevel(
  db: unknown,
  orgId: string,
  module: Module,
  use: SiblingUse,
  capability?: string,
  onFailure: 'lock' | 'throw' = 'lock',
): Promise<SiblingLevel> {
  return siblingLevel(await siblingAccessForOrg(db, orgId, module, capability, onFailure), use);
}

/**
 * ADR-017: direct lookups refuse a locked provider. The service still owns feature,
 * membership and schema readiness checks and only offers writable options at full access.
 */
export async function requirePickerProvider(
  db: AppDb,
  orgId: string,
  picker: 'accounts' | 'tasks',
): Promise<void> {
  const provider = providerFor(WMS_PROVIDERS[picker]);
  if ((await siblingAccessForOrg(db, orgId, provider, provider + '.app', 'throw')) === 'locked') {
    const name = provider === 'crm' ? 'CRM' : 'Projects';
    throw new AppError('ENTITLEMENT_MISSING', name + ' is not in your plan.', {
      details: { module: provider },
    });
  }
}

/** The one sentence every refused write shows in view only (SPEC 9.4). */
export const PLAN_READ_ONLY_MESSAGE =
  'Your plan is view only right now. Pick a plan in the Portal to make changes.';
/** The sentence for an API call when WMS is not in the plan. */
export const PLAN_LOCKED_MESSAGE = 'WMS is not in your plan yet. Add it in the Portal to use it.';

/** 402 envelope error (`{ success: false, error, code: 'ENTITLEMENT_MISSING' }`). */
export function entitlementMissingError(): AppError {
  return new AppError('ENTITLEMENT_MISSING', PLAN_LOCKED_MESSAGE, {
    details: { module: 'wms' },
  });
}

/** 402 envelope error (`{ success: false, error, code: 'PLAN_READ_ONLY' }`). */
export function planReadOnlyError(): AppError {
  return new AppError('PLAN_READ_ONLY', PLAN_READ_ONLY_MESSAGE, {
    details: { module: 'wms' },
  });
}

/** Methods that never change data. Everything else is a write. */
function isSafeMethod(method: string): boolean {
  const upper = method.toUpperCase();
  return upper === 'GET' || upper === 'HEAD' || upper === 'OPTIONS';
}

/**
 * Requests that are not GET but change no warehouse data, so they keep working in view only:
 * signing out and password help, switching warehouse or client, grid and personal preferences,
 * "seen" markers, exports, and previews (a preview computes an answer and saves nothing).
 */
const VIEW_ONLY_PREFIXES: readonly string[] = ['/api/auth/', '/api/tenancy/switch', '/api/grid-prefs/'];
const VIEW_ONLY_PATHS: ReadonlySet<string> = new Set([
  '/api/me',
  '/api/notifications/read',
  '/api/exports',
  '/api/reports/exports',
]);

/** True when a non GET request may run while the plan is view only. Pure; unit tested. */
export function allowedInViewOnly(pathname: string): boolean {
  if (VIEW_ONLY_PATHS.has(pathname)) return true;
  if (VIEW_ONLY_PREFIXES.some((prefix) => pathname.startsWith(prefix))) return true;
  // `/api/printouts/preview`, `/api/orders/ship-preview`, `/api/lp-numbers/removal-preview`.
  return /[/-]preview$/.test(pathname);
}

/**
 * defineRoute() gate. WMS not in the plan: every request is refused (402 ENTITLEMENT_MISSING).
 * View only: reads pass and every change is refused (402 PLAN_READ_ONLY), except the short
 * list in `allowedInViewOnly`. Exempt paths (health, cron tick, bootstrap) always pass;
 * `auth: 'public'` routes are exempted by the caller. `method` defaults to a read so callers
 * that only ask "may this org open the WMS" keep working.
 */
export async function requireWmsEntitlement(
  db: AppDb,
  orgId: string,
  pathname: string,
  method: string = 'GET',
): Promise<'full' | 'read_only' | undefined> {
  if (EXEMPT_PATHS.has(pathname)) return;
  const access = await wmsAccessForOrg(db, orgId);
  if (access === 'locked') throw entitlementMissingError();
  if (access === 'read_only' && !isSafeMethod(method) && !allowedInViewOnly(pathname))
    throw planReadOnlyError();
  return access;
}
