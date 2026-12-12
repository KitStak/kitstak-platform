/**
 * Known mismatches (CONFIGURATION_MATRIX.md CM-6, section 5.2): places where an app answers
 * differently from the matrix today, each keyed by its finding and the fix that will close it. They
 * run as expected failures, never as skips. A listed case that the app now answers correctly fails
 * the run ("no longer happens"), so the fix PR removes its entry here.
 *
 * An entry matches one kind of wrong answer, not one configuration: the app, the surface, the
 * expected and the actual answer, and the states it happens in. Any other wrong answer on the same
 * surface still fails.
 */
import type { MatrixApp, StateVector } from './configurations';
import { capability } from './capabilities';

export interface KnownFailure {
  /** Unique, for the report: the finding and the app. */
  readonly id: string;
  /** The finding (AF-n, M-n, G-n) that names the mismatch. */
  readonly finding: string;
  /** The fix list id, or a candidate id when the fix list has none yet. */
  readonly fix: string;
  readonly app: MatrixApp;
  /** The surface name, or a pattern over surface names. */
  readonly surface: string | RegExp;
  readonly expected: readonly string[];
  readonly actual: readonly string[];
  /** Further condition on the configuration (for example "a provider is view only"). */
  readonly when?: (states: StateVector, surface: string) => boolean;
  /** One sentence on what is wrong. */
  readonly why: string;
}

/** True when a provider of the capability behind `cap:<id>` is view only. */
export function providerViewOnly(states: StateVector, surface: string): boolean {
  const id = surface.replace(/^cap:/, '').replace(/#.*$/, '');
  return capability(id).providers.some((provider) => states[provider] === 'V');
}

export const KNOWN_FAILURES: readonly KnownFailure[] = [
  // Pulse: its F-127 slice (#257) left these two at full access; the registry calls both reads.
  {
    id: 'AF-18-pulse-ledger-feed',
    finding: 'AF-18',
    fix: 'F-127',
    app: 'pulse',
    surface: 'cap:pulse.ledger.feed',
    expected: ['on'],
    actual: ['off'],
    when: providerViewOnly,
    why: 'ledgerReady asks orgModuleFlags (full only), so a view only Ledger drops its revenue and cost from Pulse; #257 kept it as a fallback switch, the registry lists it as a read',
  },
  {
    id: 'AF-18-pulse-programs',
    finding: 'AF-18',
    fix: 'F-127',
    app: 'pulse',
    surface: 'cap:pulse.programs',
    expected: ['on'],
    actual: ['off'],
    when: providerViewOnly,
    why: 'programsReady asks projectsReady with the write use, so a view only Projects hides the Programs page and menu entry; the registry lists the page as a read',
  },
  // Crew: the F-127 slice for Crew is still to come (T-05).
  {
    id: 'AF-18-crew',
    finding: 'AF-18',
    fix: 'F-127',
    app: 'crew',
    surface: /^cap:crew\./,
    expected: ['on'],
    actual: ['off'],
    when: providerViewOnly,
    why: 'siblingStates and ledgerState ask orgSiblingFlags (full only), so a view only sibling shows as not on the plan',
  },
  // Ledger: the F-127 slice for Ledger is still to come (T-05). Its writes are full only, as they should be.
  {
    id: 'AF-18-ledger',
    finding: 'AF-18',
    fix: 'F-127',
    app: 'ledger',
    surface: /^cap:ledger\.(wms\.purchase_orders|crew\.agency_hours)$/,
    expected: ['on'],
    actual: ['off'],
    when: providerViewOnly,
    why: 'wmsPurchaseSchema and crewAvailability ask orgModuleFlags (full only), so a view only WMS or Crew hides purchase orders and the agency hours check',
  },
  // CRM: its F-127 slice is open as #268; that PR removes this entry.
  {
    id: 'AF-18-crm',
    finding: 'AF-18',
    fix: 'F-127',
    app: 'crm',
    surface: /^cap:crm\.(projects\.programs|ledger\.balances)$/,
    expected: ['on'],
    actual: ['off'],
    when: providerViewOnly,
    why: 'the programs bridge asks orgModuleFlags and ledgerOpen asks hasModule (both full only), so a view only Projects or Ledger hides its card',
  },
];

/** True when the entry describes this wrong answer. */
export function knownFailureMatches(
  entry: KnownFailure,
  app: MatrixApp,
  surface: string,
  expected: string,
  actual: string,
  states: StateVector,
): boolean {
  if (entry.app !== app) return false;
  if (typeof entry.surface === 'string' ? entry.surface !== surface : !entry.surface.test(surface))
    return false;
  if (!entry.expected.includes(expected) || !entry.actual.includes(actual)) return false;
  return entry.when ? entry.when(states, surface) : true;
}
