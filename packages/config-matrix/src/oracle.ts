/**
 * The oracle (CONFIGURATION_MATRIX.md CM-6): the expected answer of each surface for a state
 * vector, computed from the rules of sections 3.2 to 3.4 and the capability list under CR-4, never
 * written by hand per configuration. Every answer is a short string, so a test compares and a report
 * prints the same value.
 */
import { MODULES, siblingsLevel, type Module, type SiblingUse } from '@kitstak/entitlements';
import { capability, type CrossAppCapability } from './capabilities';
import { accessFor, openApps, type StateVector } from './configurations';

/** Not checked in this configuration (for example a card in an app that shows its locked screen). */
export const NOT_APPLICABLE = 'n/a';

/** The app's own gate (section 3.2): `full`, `read_only` or `locked`. */
export function expectedGate(states: StateVector, module: Module): string {
  return accessFor(states[module]);
}

export type ApiKind = 'read' | 'write';

/**
 * An API call into the app (section 3.2, ADR-017): a read answers 200 at F and V; a write answers
 * 200 at F and 402 read only at V; everything answers 402 locked at L and A.
 */
export function expectedApi(states: StateVector, module: Module, kind: ApiKind): string {
  const access = accessFor(states[module]);
  if (access === 'locked') return '402 locked';
  if (access === 'read_only' && kind === 'write') return '402 read_only';
  return '200';
}

/**
 * What a probe reports for a sibling gate. `level` probes can tell read only apart
 * (`full`, `read_only`, `off`); `boolean` probes only say whether the feature shows (`on`, `off`).
 */
export type CapabilityAnswer = 'level' | 'boolean';

export interface CapabilityProbeShape {
  /** How the probed function uses the providers (CR-4): showing data, writing through them, or closing a fallback. */
  readonly use: SiblingUse;
  readonly answers: CapabilityAnswer;
}

/** The CR-4 level of a capability's providers for one use: the lowest over the providers. */
export function providerLevel(cap: CrossAppCapability, states: StateVector, use: SiblingUse): string {
  return siblingsLevel(
    cap.providers.map((provider) => accessFor(states[provider])),
    use,
  );
}

/**
 * The expected answer of one sibling gate (section 3.3). The host's own state is the plan gate's
 * job (its API and page rows): a card is checked only while the host opens, and a `write` or
 * `closes_fallback` use only while the host is at full access. Inside that, the answer is CR-4 over
 * the providers.
 */
export function expectedCapability(id: string, states: StateVector, probe: CapabilityProbeShape): string {
  const cap = capability(id);
  const host = accessFor(states[cap.host]);
  if (host === 'locked') return NOT_APPLICABLE;
  if (probe.use !== 'read' && host !== 'full') return NOT_APPLICABLE;
  const level = providerLevel(cap, states, probe.use);
  if (probe.answers === 'level') return level;
  return level === 'off' ? 'off' : 'on';
}

/** A probe's answer for a level, in the probe's own vocabulary. */
export function capabilityAnswer(level: 'full' | 'read_only' | 'off', answers: CapabilityAnswer): string {
  if (answers === 'level') return level;
  return level === 'off' ? 'off' : 'on';
}

/** A list of apps as the report writes it: `MODULES` order, comma separated, `none` when empty. */
export function appList(apps: Iterable<string>): string {
  const set = new Set(apps);
  const ordered = MODULES.filter((module) => set.has(module));
  return ordered.length === 0 ? 'none' : ordered.join(',');
}

/**
 * The apps the app switcher of `current` opens (section 3.4: the same list as the launcher tiles,
 * V opens), besides the Portal and the app itself.
 */
export function expectedSwitcher(states: StateVector, current: Module | 'portal'): string {
  return appList(openApps(states).filter((module) => module !== current));
}

/** The Portal launcher tiles for an owner (section 3.4): one per app at F or V, none for L and A. */
export function expectedLauncher(states: StateVector): string {
  return appList(openApps(states));
}

/** The Portal search sources (section 3.4): one per app at F or V, none for L and A. */
export function expectedSearchSources(states: StateVector): string {
  return appList(openApps(states));
}
