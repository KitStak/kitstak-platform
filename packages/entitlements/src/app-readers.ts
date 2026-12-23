/**
 * The entitlement readers every app's `server/entitlements.ts` binds (T-13, TD-05): the app's own
 * access level, the module flags of the app switcher and the sibling level of one integration. The
 * offline allow all rule and the order of the steps live here once. What differs per app stays an
 * explicit parameter: the read itself (its database handle and scope), what a failed read answers
 * and, for the access level, the allow all rule of Crew and Ledger.
 *
 * A failed read (`onReadFailure`) is a real difference between the apps and is kept as it was:
 *  - module flags: Crew and Ledger answer every app locked; Projects and Pulse throw.
 *  - sibling level: Ledger and the CRM answer `off`; Projects and Pulse throw.
 *  - access level: every app throws, so the reader has no such option.
 */
import { offlineEntitlements } from './dev';
import type { Module } from './modules';
import type { ModuleAccess } from './read';
import { siblingLevel, type SiblingLevel, type SiblingUse } from './sibling';

export type ModuleFlags = Readonly<Record<Module, boolean>>;

const allFlags = (value: boolean): ModuleFlags => ({
  crm: value,
  wms: value,
  projects: value,
  pulse: value,
  crew: value,
  ledger: value,
});

export interface ModuleAccessReaderOptions<Args extends readonly unknown[]> {
  /**
   * The app's read of the access level (its database handle, its scope, the module and the
   * capability). It gets the reader's arguments as they are. Its answer and its error pass through.
   */
  readonly read: (...args: Args) => Promise<ModuleAccess>;
  /**
   * When to answer `full` without a read. Left out: the offline allow all rule on `process.env`
   * (`offlineEntitlements()`), as Projects, the CRM, Pulse and the WMS gate. Crew and Ledger pass their own,
   * because they take the flag from an `env` argument and production and Vercel from `process.env`.
   */
  readonly bypass?: (...args: Args) => boolean;
}

/**
 * An org's access level to a module: `full` when the bypass says so, without a read, and otherwise
 * what the app's read answers. Nothing is caught: a failed read rejects with the error as it is.
 * The bypass is asked on every call, never when the reader is made.
 */
export function createModuleAccessReader<Args extends readonly unknown[]>(
  options: ModuleAccessReaderOptions<Args>,
): (...args: Args) => Promise<ModuleAccess> {
  return async (...args) => {
    if (options.bypass ? options.bypass(...args) : offlineEntitlements()) return 'full';
    return options.read(...args);
  };
}

export interface ModuleFlagsReaderOptions {
  /** The app's read of every module's flag for the org (its database handle and scope). */
  readonly read: (orgId: string) => Promise<ModuleFlags>;
  /** `locked`: a failed read answers every app locked. `throw`: the error is thrown on as it is. */
  readonly onReadFailure: 'locked' | 'throw';
  /** Called with the error before a `locked` answer (Ledger logs it). */
  readonly onError?: (error: unknown) => void;
}

/** Every module's entitlement for the org (app switcher). Offline allow all answers every app open. */
export function createModuleFlagsReader(
  options: ModuleFlagsReaderOptions,
): (orgId: string) => Promise<ModuleFlags> {
  return async (orgId) => {
    if (offlineEntitlements()) return allFlags(true);
    if (options.onReadFailure === 'throw') return await options.read(orgId);
    try {
      return await options.read(orgId);
    } catch (error) {
      options.onError?.(error);
      return allFlags(false);
    }
  };
}

export interface SiblingLevelReaderOptions {
  /** The app's read of the org's access to one module, with the integration's capability. */
  readonly access: (orgId: string, module: Module, capability?: string) => Promise<ModuleAccess>;
  /** `off`: a failed read hides the integration. `throw`: the error is thrown on as it is. */
  readonly onReadFailure: 'off' | 'throw';
  /** Called with the error before an `off` answer (Ledger logs it). */
  readonly onError?: (error: unknown) => void;
}

/**
 * What an app may do with a sibling app's data (CR-4, F-127): `siblingLevel` of the org's access
 * to it. Offline allow all answers `full` without a read.
 */
export function createSiblingLevelReader(
  options: SiblingLevelReaderOptions,
): (orgId: string, module: Module, use: SiblingUse, capability?: string) => Promise<SiblingLevel> {
  return async (orgId, module, use, capability) => {
    if (offlineEntitlements()) return 'full';
    if (options.onReadFailure === 'throw')
      return siblingLevel(await options.access(orgId, module, capability), use);
    try {
      return siblingLevel(await options.access(orgId, module, capability), use);
    } catch (error) {
      options.onError?.(error);
      return 'off';
    }
  };
}
