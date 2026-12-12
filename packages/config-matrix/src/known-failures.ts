/**
 * Known mismatches (CONFIGURATION_MATRIX.md CM-6, section 5.2): places where an app answers
 * differently from the matrix today, each keyed by its finding and the fix that will close it. They
 * run as expected failures, never as skips. A listed case that the app now answers correctly fails
 * the run ("no longer happens"), so the fix PR removes its entry here.
 *
 * An entry matches one kind of wrong answer, not one configuration: the app, the surfaces, the
 * expected and the actual answer, and the states it happens in. Any other wrong answer on the same
 * surface still fails. Surfaces are named one by one, never by a pattern: a new surface is never a
 * known failure by accident, and a named surface that no check reads any more makes the entry stale.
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
  /** The surface, or the surfaces, by name. */
  readonly surface: string | readonly string[];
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
  // Crew: the F-127 slice for Crew is still to come (T-05). Each sibling state Crew shows, by name.
  {
    id: 'AF-18-crew',
    finding: 'AF-18',
    fix: 'F-127',
    app: 'crew',
    surface: [
      'cap:crew.sites.from_wms',
      'cap:crew.jobs.from_pulse',
      'cap:crew.builds.from_projects',
      'cap:crew.crm.won_deals',
      'cap:crew.ledger.agency_check',
    ],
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
    surface: ['cap:ledger.wms.purchase_orders', 'cap:ledger.crew.agency_hours'],
    expected: ['on'],
    actual: ['off'],
    when: providerViewOnly,
    why: 'wmsPurchaseSchema and crewAvailability ask orgModuleFlags (full only), so a view only WMS or Crew hides purchase orders and the agency hours check',
  },
  // CRM: none since its F-127 slice (#268).
];

/** The surfaces an entry names. */
export function knownFailureSurfaces(entry: KnownFailure): readonly string[] {
  return typeof entry.surface === 'string' ? [entry.surface] : entry.surface;
}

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
  if (!knownFailureSurfaces(entry).includes(surface)) return false;
  if (!entry.expected.includes(expected) || !entry.actual.includes(actual)) return false;
  return entry.when ? entry.when(states, surface) : true;
}
