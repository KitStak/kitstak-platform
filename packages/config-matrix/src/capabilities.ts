/**
 * The built cross-app capabilities of docs/architecture/CAPABILITY_REGISTRY.md section 5.3 (T-16),
 * the oracle's data: which app shows the feature (the host, the id's first segment), which apps it
 * reads or writes (its providers), and its mode. Targets and capabilities still in review are left
 * out until they are built. When `@kitstak/capabilities` exists (T-09), this list moves there and
 * the matrix reads it from the registry.
 */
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

function cap(
  id: string,
  mode: CapabilityMode,
  providers: readonly Module[],
  closesFallback = false,
): CrossAppCapability {
  const host = id.split('.')[0] as Module;
  return { id, host, providers, mode, ...(closesFallback ? { closesFallback } : {}) };
}

/** 35 built capabilities, in the registry's order. */
export const CROSS_APP_CAPABILITIES: readonly CrossAppCapability[] = [
  cap('crm.projects.tasks', 'write', ['projects']),
  cap('crm.projects.programs', 'read', ['projects']),
  cap('crm.projects.deal_won', 'write', ['projects']),
  cap('crm.pulse.profit', 'read', ['pulse']),
  cap('crm.ledger.balances', 'read', ['ledger']),
  cap('crm.wms.activity', 'read', ['wms']),
  cap('crm.wms.client_link', 'read', ['wms']),
  cap('wms.crm.accounts', 'write', ['crm']),
  cap('wms.projects.tasks', 'write', ['projects']),
  cap('wms.pulse.profit', 'read', ['pulse']),
  cap('wms.billing.to_ledger', 'write', ['ledger']),
  cap('wms.people.from_crew', 'read', ['crew']),
  cap('projects.crm.deals', 'read', ['crm']),
  cap('projects.inventory.availability', 'read', ['wms']),
  cap('projects.pulse.profit', 'read', ['pulse']),
  cap('projects.crew.time_off', 'read', ['crew']),
  cap('pulse.crm.deals', 'read', ['crm']),
  cap('pulse.wms.jobs', 'read', ['wms']),
  cap('pulse.projects.time', 'read', ['projects']),
  cap('pulse.programs', 'read', ['projects']),
  cap('pulse.labor.from_crew', 'read', ['crew'], true),
  cap('pulse.ledger.feed', 'read', ['ledger']),
  cap('crew.sites.from_wms', 'read', ['wms']),
  cap('crew.jobs.from_pulse', 'read', ['pulse']),
  cap('crew.builds.from_projects', 'read', ['projects']),
  cap('crew.crm.won_deals', 'read', ['crm']),
  cap('crew.ledger.agency_check', 'read', ['ledger']),
  cap('ledger.crm.accounts', 'write', ['crm']),
  cap('ledger.wms.bills', 'write', ['wms']),
  cap('ledger.wms.purchase_orders', 'read', ['wms']),
  cap('ledger.pulse.billing', 'write', ['pulse']),
  cap('ledger.pulse.close', 'write', ['pulse']),
  cap('ledger.projects.tasks', 'write', ['projects']),
  cap('ledger.projects.programs', 'write', ['projects']),
  cap('ledger.crew.agency_hours', 'read', ['crew']),
];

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
