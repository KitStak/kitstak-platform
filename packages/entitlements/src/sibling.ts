/**
 * The one rule for what an app may do with a sibling app's data, from the sibling's access level
 * (docs/architecture/CAPABILITY_REGISTRY.md CR-4, task T-05, F-127, finding AF-18):
 *
 *   - `read`: showing the sibling's data. Full access shows it; view only shows it read only; only a
 *     locked sibling hides it. History stays visible after an app is removed (LIFE-03, MOD-06).
 *   - `write`: writing into or through the sibling. Full access only.
 *   - `closes_fallback`: a link that turns off something the host does alone (today Crew hours
 *     closing Pulse's manual punches). Full access only, so a view only sibling reopens the fallback
 *     and its history stays readable.
 *
 * Background jobs ask `jobMayRun` instead (LC-2). Apps pass the level they already read (their
 * `org<App>Access` or `getModuleAccess`), so the environment posture stays in the app and the
 * decision is made here, once.
 */
import type { ModuleAccess } from './read';

/** How a host uses a sibling. */
export type SiblingUse = 'read' | 'write' | 'closes_fallback';

/** What the host may do: everything the use allows, show it read only, or nothing. */
export type SiblingLevel = 'full' | 'read_only' | 'off';

/** The level a host gets for one use of a sibling at `access`. */
export function siblingLevel(access: ModuleAccess, use: SiblingUse): SiblingLevel {
  if (access === 'full') return 'full';
  if (access === 'read_only' && use === 'read') return 'read_only';
  return 'off';
}

/** True when the sibling's data may be shown at all (full or read only). */
export function siblingShows(access: ModuleAccess): boolean {
  return siblingLevel(access, 'read') !== 'off';
}

/**
 * The level for a link that needs several siblings: the lowest over all of them, so a link that
 * reads two apps is read only when either is view only and off when either is locked.
 */
export function siblingsLevel(accesses: readonly ModuleAccess[], use: SiblingUse): SiblingLevel {
  let level: SiblingLevel = 'full';
  for (const access of accesses) {
    const one = siblingLevel(access, use);
    if (one === 'off') return 'off';
    if (one === 'read_only') level = 'read_only';
  }
  return level;
}
