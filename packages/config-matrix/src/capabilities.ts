/** Use the production inventory, keeping the independent CR-4 oracle in oracle.ts. */
import { CAPABILITIES, type Capability } from '@kitstak/capabilities/registry';
import type { Module } from '@kitstak/entitlements';

export type CapabilityMode = 'read' | 'write';

export interface CrossAppCapability {
  readonly id: string;
  /** The app whose screen or API shows the feature. */
  readonly host: Module;
  /** The other apps in `requires`. */
  readonly providers: readonly Module[];
  readonly mode: CapabilityMode;
  /** True when the capability turns off something the host does alone (CR-4 added rule). */
  readonly closesFallback?: boolean;
}

export const CROSS_APP_CAPABILITIES: readonly CrossAppCapability[] = Object.entries<Capability>(
  CAPABILITIES,
).flatMap(([id, def]) => {
  if (def.planned || def.inReview || def.requires.length < 2) return [];
  const host = id.split('.')[0] as Module;
  return [
    {
      id,
      host,
      providers: def.requires.flat().filter((m) => m !== host),
      mode: def.mode,
      ...(def.closesFallback ? { closesFallback: true } : {}),
    },
  ];
});
/** The capability with this id, or a thrown error (a probe naming an unknown id is a bug). */
export function capability(id: string): CrossAppCapability {
  const found = CROSS_APP_CAPABILITIES.find((entry) => entry.id === id);
  if (!found) throw new Error(`Unknown cross-app capability ${id}`);
  return found;
}

/** The capabilities a host app shows. */
export function capabilitiesOf(host: Module): readonly CrossAppCapability[] {
  return CROSS_APP_CAPABILITIES.filter((entry) => entry.host === host);
}
